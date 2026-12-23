#!/bin/bash
# Regression tests for the safety checks in deploy/sleipnir/deploy.sh.
# Runs deploy.sh against throw-away stack directories with a fake `docker`
# (scripts/ci/deploy-guard/fake-docker): no container, network or real stack is touched.
# Tokens are synthetic. In CI, REAL_DOCKER=/usr/bin/docker makes `compose config` use the
# real Docker Compose interpolation; locally PyYAML is used.
#   scripts/ci/test-deploy-guard.sh
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
deploy=$repo/deploy/sleipnir/deploy.sh
fixture=$repo/scripts/ci/deploy-guard/rc4a-compose.yaml
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"; ln -s "$repo/scripts/ci/deploy-guard/fake-docker" "$work/bin/docker"
export PATH="$work/bin:$PATH"

rnd(){ head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=' | cut -c1-43; }
tok1=$(rnd); tok2=$(rnd)
rev=$(printf 'a%.0s' {1..40}); other=$(printf 'b%.0s' {1..40})
fe=ghcr.io/skords83/family-frontend@sha256:$(printf '1%.0s' {1..64})
be=ghcr.io/skords83/family-backend@sha256:$(printf '2%.0s' {1..64})
be_other=ghcr.io/skords83/family-backend@sha256:$(printf '3%.0s' {1..64})
rc4_be=localhost/family-backend-rc4:3dfeb4cc2a39ea9388c1cb4ae6c3fb553bf09f80
rc4_fe=localhost/family-frontend-static:rc4a-1

pass=0; fail=0
ok(){ echo "PASS $1"; pass=$((pass+1)); }
ko(){ echo "FAIL $1"; [[ -n ${2:-} ]] && sed 's/^/     | /' <<<"$2" | tail -8; fail=$((fail+1)); }

# Compose variants -------------------------------------------------------------------------
ghcr(){ # RC4a fixture switched to image variables, as in compose.proposal.diff
  python3 -I - "$1" <<'EOF'
import re,sys
s=sys.stdin.read() if False else open(sys.argv[1]).read()
s=s.replace("    image: localhost/family-backend-rc4:3dfeb4cc2a39ea9388c1cb4ae6c3fb553bf09f80\n    pull_policy: never",
            "    image: ${FAMILY_BACKEND_IMAGE:?FAMILY_BACKEND_IMAGE fehlt in .env}\n    pull_policy: missing")
s=s.replace("    pull_policy: never\n    image: localhost/family-frontend-static:rc4a-1",
            "    pull_policy: missing\n    image: ${FAMILY_FRONTEND_IMAGE:?FAMILY_FRONTEND_IMAGE fehlt in .env}")
assert s.count("FAMILY_")>=2 and "family-backend-rc4" not in s
print(s,end="")
EOF
}
setflag(){ # <file> <KEY> <yaml-value>: replace one backend environment entry
  python3 -I - "$@" <<'EOF'
import re,sys
p,k,v=sys.argv[1:]
s=open(p).read()
s2,n=re.subn(rf"(?m)^(      {k}: ).*$", lambda m: m.group(1)+v, s)
assert n==1,(k,n)
open(p,"w").write(s2)
EOF
}

# Stack setup ------------------------------------------------------------------------------
# new_stack <variant rc4a|ghcr> [KEY=VALUE overrides for .env, "KEY=" removes the value]
new_stack(){
  local variant=$1; shift
  stack=$(mktemp -d "$work/stack.XXXX"); state=$(mktemp -d "$work/state.XXXX")
  if [[ $variant == ghcr ]]; then ghcr "$fixture" > "$stack/compose.yaml"; else cp "$fixture" "$stack/compose.yaml"; fi
  {
    echo "POSTGRES_PASSWORD=synthetic-pg"
    echo "FAMILY_APP_PASSWORD_URI=synthetic-app"
    echo "JWT_SECRET=synthetic-jwt"
    echo "FAMILY_TELEMETRY_TOKEN=$tok1"
    echo "FAMILY_HEATING_CONTROL_TOKEN=$tok2"
    [[ $variant == ghcr ]] && { echo "FAMILY_FRONTEND_IMAGE=$rc4_fe"; echo "FAMILY_BACKEND_IMAGE=$rc4_be"; }
  } > "$stack/.env"
  local kv
  for kv in "$@"; do
    grep -v "^${kv%%=*}=" "$stack/.env" > "$stack/.env.tmp"; echo "$kv" >> "$stack/.env.tmp"; mv "$stack/.env.tmp" "$stack/.env"
  done
  chmod 600 "$stack/.env"
  python3 -I - "$state" "$rev" "$other" "$fe" "$be" "$be_other" "$rc4_fe" "$rc4_be" <<'EOF'
import json,sys
st,rev,other,fe,be,be_other,rc4_fe,rc4_be=sys.argv[1:]
lab=lambda r: {"org.opencontainers.image.revision":r,"de.skords.family.schema":"3"}
json.dump({fe:{"id":"sha256:fe-new","user":"1001:1001","labels":lab(rev)},
           be:{"id":"sha256:be-new","user":"1000:1000","labels":lab(rev)},
           be_other:{"id":"sha256:be-other","user":"1000:1000","labels":lab(other)},
           rc4_fe:{"id":"sha256:fe-rc4a","user":"1001:1001","labels":{}},
           rc4_be:{"id":"sha256:be-rc4","user":"1000:1000","labels":{}}},open(st+"/images.json","w"))
EOF
  # "Running" stack before the test: rendered from the stack's own config.
  FAKE_STATE=$state FAMILY_STACK_DIR=$stack bash -c 'cd "$FAMILY_STACK_DIR" && docker compose --project-name family up -d >/dev/null 2>&1' || true
  : > "$state/calls.log"
  cp -p "$stack/compose.yaml" "$stack/.env" "$state/" # snapshot for "unchanged" checks
}
run(){ out=$(cd "$work" && env FAKE_STATE="$state" FAMILY_STACK_DIR="$stack" "$@" bash "$deploy" "${args[@]}" 2>&1); rc=$?; }
unchanged(){ cmp -s "$stack/compose.yaml" "$state/compose.yaml" && cmp -s "$stack/.env" "$state/.env"; }
running(){ python3 -I -c 'import json,sys;r=json.load(open(sys.argv[1]+"/running.json"))[sys.argv[2]];print(r["image"]);print("\n".join(r["env"]))' "$state" "$1"; }
called(){ grep -qE "$1" "$state/calls.log"; }
expect_refused(){ # <name> <pattern in output>
  if [[ $rc != 0 ]] && grep -qE "$2" <<<"$out" && unchanged && ! called '^pull|compose .* up'; then ok "$1"; else ko "$1 (rc=$rc)" "$out"; fi
}

echo '== 1. check: produktive P0-Konfiguration (RC4a-Compose, ENABLED=true, v2-Token gesetzt)'
new_stack rc4a; args=(check); run
if [[ $rc == 0 ]] && grep -q 'ENABLED=true, Node-RED-Sync aktiv, v2-Token gesetzt' <<<"$out" && grep -q 'HINWEIS' <<<"$out" \
   && grep -q "backend $rc4_be" <<<"$out" && grep -q 'DB-Schema 3' <<<"$out" && unchanged && ! called 'up|pull'; then
  ok 'check akzeptiert den Produktionsmodus, meldet fehlende Image-Variablen nur als Hinweis, ändert nichts'
else ko 'check Produktionsmodus' "$out"; fi
grep -qF -- "$tok2" <<<"$out" && ko 'check gibt das v2-Token aus' || ok 'check gibt keine Token aus'

new_stack rc4a; setflag "$stack/compose.yaml" HEATING_CONTROL_ENABLED "'false'"
setflag "$stack/compose.yaml" FAMILY_HEATING_CONTROL_TOKEN "''"; cp -p "$stack/compose.yaml" "$state/"; args=(check); run
[[ $rc == 0 ]] && grep -q 'ENABLED=false, Gateway aus' <<<"$out" && ok 'check akzeptiert Gateway aus (ENABLED=false, kein v2-Token)' || ko 'Gateway aus' "$out"

echo '== 2. ungültige Tokens'
for c in "v2-Token leer|FAMILY_HEATING_CONTROL_TOKEN=|P0 token required|FAMILY_HEATING_CONTROL_TOKEN" \
         "v2-Token 42 Zeichen|FAMILY_HEATING_CONTROL_TOKEN=${tok2:0:42}|FAMILY_HEATING_CONTROL_TOKEN \(Format\)" \
         "v2-Token unzulässiges Zeichen|FAMILY_HEATING_CONTROL_TOKEN=${tok2:0:42}+|FAMILY_HEATING_CONTROL_TOKEN \(Format\)" \
         "v2-Token gleich v1-Token|FAMILY_HEATING_CONTROL_TOKEN=$tok1|= v1-Token" \
         "v1-Token ungültig|FAMILY_TELEMETRY_TOKEN=kurz|FAMILY_TELEMETRY_TOKEN \(Format\)"; do
  IFS='|' read -r name kv pat <<<"$c"
  for mode in check deploy; do
    new_stack ghcr "$kv"
    if [[ $mode == check ]]; then args=(check); else args=(deploy "$fe" "$be"); fi
    run; expect_refused "$mode verweigert: $name" "$pat"
  done
done

echo '== 3. Schreibrechte / Freigabe'
for c in "WRITE=true|HEATING_CONTROL_WRITE='true'" "P0=false|HEATING_CONTROL_P0='false'" \
         "RELEASE=approved|HEATING_CONTROL_RELEASE=approved" "SOURCE nicht loki|HEATING_SOURCE=ha" \
         "ENABLED ungültig|HEATING_CONTROL_ENABLED=yes"; do
  IFS='|' read -r name flag <<<"$c"
  for mode in check deploy; do
    new_stack ghcr; setflag "$stack/compose.yaml" "${flag%%=*}" "${flag#*=}"; cp -p "$stack/compose.yaml" "$state/"
    if [[ $mode == check ]]; then args=(check); else args=(deploy "$fe" "$be"); fi
    run; expect_refused "$mode verweigert: $name" 'nicht im zulässigen Sperrmodus'
  done
done
new_stack ghcr; setflag "$stack/compose.yaml" HEATING_CONTROL_P0 "'false'"; setflag "$stack/compose.yaml" HEATING_CONTROL_WRITE "'true'"
setflag "$stack/compose.yaml" HEATING_CONTROL_RELEASE approved; cp -p "$stack/compose.yaml" "$state/"
args=(deploy "$fe" "$be"); run; expect_refused 'deploy verweigert vollständige Schreibfreigabe (P0=false, WRITE=true, approved)' 'Sperrmodus'

echo '== 4. deploy: Vorbedingungen'
new_stack rc4a; args=(deploy "$fe" "$be"); run
expect_refused 'deploy auf RC4a-Compose ohne Image-Variablen verweigert' 'FAMILY_\*_IMAGE'
new_stack ghcr; args=(deploy ghcr.io/skords83/family-frontend:latest "$be"); run; expect_refused 'deploy verweigert Tag statt Digest' 'kein GHCR-Digest'
new_stack ghcr; args=(deploy "$fe" "$be_other"); run
[[ $rc != 0 ]] && grep -q 'nicht aus demselben Commit' <<<"$out" && unchanged && ! called 'compose .* up' && ok 'deploy verweigert Images aus verschiedenen Commits' || ko 'Commit-Gleichheit' "$out"
new_stack ghcr; args=(deploy "$fe" "$be"); run FAKE_SCHEMA=2
[[ $rc != 0 ]] && grep -q 'erwartet Schema 3, Datenbank hat 2' <<<"$out" && unchanged && ! called 'compose .* up|pg_dump' && ok 'deploy verweigert Schema-Abweichung vor Backup' || ko 'Schema' "$out"

echo '== 5. deploy: Erfolg mit produktiver P0-Konfiguration'
new_stack ghcr; args=(deploy "$fe" "$be"); run; r=$(running backend)
backup=$(ls -d "$stack"/.deploy-backups/*-aaaaaaa 2>/dev/null | head -1)
if [[ $rc == 0 ]] && grep -q 'Deployment aaaaaaa aktiv' <<<"$out" && grep -qx "FAMILY_BACKEND_IMAGE=$be" "$stack/.env" \
   && grep -qx "FAMILY_FRONTEND_IMAGE=$fe" "$stack/.env" && [[ $(head -1 <<<"$r") == "$be" ]] \
   && grep -qx 'HEATING_CONTROL_ENABLED=true' <<<"$r" && grep -qx 'HEATING_CONTROL_WRITE=false' <<<"$r" \
   && grep -qx "FAMILY_HEATING_CONTROL_TOKEN=$tok2" <<<"$r" && [[ -n $backup ]] && cmp -s "$backup/.env" "$state/.env" \
   && cmp -s "$backup/compose.yaml" "$state/compose.yaml" && grep -q "backend $rc4_be" "$backup/previous-images.txt"; then
  ok 'deploy wechselt Images, behält ENABLED=true + v2-Token, sichert Compose/.env/Images/Dump'
else ko 'deploy Erfolg' "$out"; fi
[[ $(stat -c %a "$stack/.env") == 600 ]] && ok '.env behält Modus 600' || ko ".env Modus $(stat -c %a "$stack/.env")"

echo '== 6. deploy: automatisches Rollback'
new_stack ghcr; args=(deploy "$fe" "$be"); run FAKE_UNHEALTHY=1
[[ $rc != 0 ]] && grep -q 'zurückgerollt' <<<"$out" && unchanged && [[ $(running backend | head -1) == "$rc4_be" ]] \
  && ok 'ungesunde neue Version: .env/Compose zurück, RC4 läuft wieder' || ko 'Auto-Rollback unhealthy' "$out"
new_stack ghcr; args=(deploy "$fe" "$be"); run FAKE_UP_FAIL=1
[[ $rc != 0 ]] && grep -q 'zurückgerollt' <<<"$out" && unchanged && ok 'fehlgeschlagenes up: Rollback' || ko 'Auto-Rollback up' "$out"

echo '== 7. rollback auf die bisherige RC4a-Compose'
mk_backup(){ b=$(mktemp -d "$stack/.deploy-backups-test.XXXX"); cp "$fixture" "$b/compose.yaml"
  printf 'POSTGRES_PASSWORD=synthetic-pg\nFAMILY_APP_PASSWORD_URI=synthetic-app\nJWT_SECRET=synthetic-jwt\nFAMILY_TELEMETRY_TOKEN=%s\nFAMILY_HEATING_CONTROL_TOKEN=%s\n' "$tok1" "$1" > "$b/.env"; }
new_stack ghcr FAMILY_FRONTEND_IMAGE="$fe" FAMILY_BACKEND_IMAGE="$be"; mk_backup "$tok2"; args=(rollback "$b"); run; r=$(running backend)
if [[ $rc == 0 ]] && grep -q 'Rollback abgeschlossen' <<<"$out" && cmp -s "$stack/compose.yaml" "$fixture" \
   && [[ $(head -1 <<<"$r") == "$rc4_be" ]] && grep -qx 'HEATING_CONTROL_ENABLED=true' <<<"$r" \
   && grep -qx 'HEATING_CONTROL_P0=true' <<<"$r" && grep -qx "FAMILY_HEATING_CONTROL_TOKEN=$tok2" <<<"$r" \
   && grep -q 'ENABLED=true, Node-RED-Sync aktiv' <<<"$out"; then
  ok 'rollback auf RC4a-Compose (ohne Image-Variablen) gelingt, Produktionsmodus bleibt erhalten'
else ko 'rollback RC4a' "$out"; fi
new_stack ghcr FAMILY_FRONTEND_IMAGE="$fe" FAMILY_BACKEND_IMAGE="$be"; mk_backup "$tok2"; setflag "$b/compose.yaml" HEATING_CONTROL_WRITE "'true'"
args=(rollback "$b"); run; expect_refused 'rollback verweigert Sicherung mit WRITE=true, bevor etwas kopiert wird' 'Sperrmodus'
new_stack ghcr FAMILY_FRONTEND_IMAGE="$fe" FAMILY_BACKEND_IMAGE="$be"; mk_backup ""; args=(rollback "$b"); run
expect_refused 'rollback verweigert Sicherung mit leerem v2-Token' 'P0 token required|FAMILY_HEATING_CONTROL_TOKEN'
new_stack ghcr; b=$(mktemp -d "$stack/.empty.XXXX"); args=(rollback "$b"); run; expect_refused 'rollback verweigert unvollständige Sicherung' 'unvollständig'

echo "== Ergebnis: $pass bestanden, $fail fehlgeschlagen"
[[ $fail == 0 ]]
