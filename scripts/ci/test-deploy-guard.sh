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

# Every plain ${VAR} of the fixture gets a synthetic value: deploy.sh refuses unset variables.
plain_vars(){ grep -oE '\$\{[A-Z_][A-Z0-9_]*\}' "$fixture" | tr -d '${}' | sort -u | sed 's/$/=synthetic/'; }

pass=0; fail=0
ok(){ echo "PASS $1"; pass=$((pass+1)); }
ko(){ echo "FAIL $1"; [[ -n ${2:-} ]] && sed 's/^/     | /' <<<"$2" | tail -8; fail=$((fail+1)); }

# Compose variants -------------------------------------------------------------------------
ghcr(){ # RC4a fixture switched to image variables (state after deploy.sh adopt)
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
tagged(){ # production since RC5-UX: GHCR tag + pull_policy always, as edited in Dockhand
  sed -e 's|^    image: localhost/family-backend-rc4:.*|    image: ghcr.io/skords83/family-backend:main-aaaaaaa|' \
      -e 's|^    image: localhost/family-frontend-static:rc4a-1|    image: ghcr.io/skords83/family-frontend:main-aaaaaaa|' \
      -e '/^  backend:/,/^  frontend:/s|^    pull_policy: never|    pull_policy: always|' \
      -e '/^  frontend:/,$s|^    pull_policy: never|    pull_policy: always|' "$1"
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
  case $variant in
    ghcr) ghcr "$fixture" > "$stack/compose.yaml" ;;
    tag) tagged "$fixture" > "$stack/compose.yaml" ;;
    *) cp "$fixture" "$stack/compose.yaml" ;;
  esac
  {
    echo "POSTGRES_PASSWORD=synthetic-pg"
    echo "FAMILY_APP_PASSWORD_URI=synthetic-app"
    echo "JWT_SECRET=synthetic-jwt"
    echo "FAMILY_TELEMETRY_TOKEN=$tok1"
    echo "FAMILY_HEATING_CONTROL_TOKEN=$tok2"
    plain_vars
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
lab=lambda r: {"org.opencontainers.image.revision":r,"de.skords.family.schema":"3","de.skords.family.heating-contract":"2"}
json.dump({fe:{"id":"sha256:fe-new","user":"1001:1001","labels":lab(rev),"digests":[fe]},
           be:{"id":"sha256:be-new","user":"1000:1000","labels":lab(rev),"digests":[be]},
           "ghcr.io/skords83/family-frontend:main-aaaaaaa":{"id":"sha256:fe-new","user":"1001:1001","labels":lab(rev),"digests":[fe]},
           "ghcr.io/skords83/family-backend:main-aaaaaaa":{"id":"sha256:be-new","user":"1000:1000","labels":lab(rev),"digests":[be]},
           be_other:{"id":"sha256:be-other","user":"1000:1000","labels":lab(other)},
           rc4_fe:{"id":"sha256:fe-rc4a","user":"1001:1001","labels":{}},
           rc4_be:{"id":"sha256:be-rc4","user":"1000:1000","labels":{}}},open(st+"/images.json","w"))
EOF
  # "Running" stack before the test: rendered from the stack's own config.
  FAKE_STATE=$state FAMILY_STACK_DIR=$stack bash -c 'cd "$FAMILY_STACK_DIR" && docker compose --project-name family up -d >/dev/null 2>&1' || true
  : > "$state/calls.log"
  cp -p "$stack/compose.yaml" "$stack/.env" "$state/" # snapshot for "unchanged" checks
}
modefile=$work/no-mode-file # default: no operator decision on file = p0
run(){ out=$(cd "$work" && env FAKE_STATE="$state" FAMILY_STACK_DIR="$stack" FAMILY_HEATING_MODE_FILE="$modefile" \
  FAMILY_HEATING_MODE_OWNER="$(id -u)" "$@" bash "$deploy" "${args[@]}" 2>&1); rc=$?; }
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
new_stack ghcr; args=(deploy ghcr.io/skords83/family-frontend:latest "$be"); run; expect_refused 'deploy verweigert Tag statt Digest' 'kein Digest'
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

echo '== 7. rollback: nur die Images einer Sicherung, mit allen Prüfungen eines Deployments'
mk_backup(){ # <v2-token> [with-images]: backup with the RC4a compose and optionally digest lines
  mkdir -p "$stack/.deploy-backups"; b=$(mktemp -d "$stack/.deploy-backups/test.XXXX"); cp "$fixture" "$b/compose.yaml"
  { printf 'POSTGRES_PASSWORD=synthetic-pg\nFAMILY_APP_PASSWORD_URI=synthetic-app\nJWT_SECRET=synthetic-jwt\nFAMILY_TELEMETRY_TOKEN=%s\nFAMILY_HEATING_CONTROL_TOKEN=%s\n' "$tok1" "$1"; plain_vars
    [[ -z ${2:-} ]] || printf 'FAMILY_FRONTEND_IMAGE=%s\nFAMILY_BACKEND_IMAGE=%s\n' "$fe" "$be"; } > "$b/.env"; }
new_stack ghcr; mk_backup "$tok2" images; setflag "$b/compose.yaml" HEATING_CONTROL_WRITE "'true'"
args=(rollback "$b"); run; r=$(running backend)
if [[ $rc == 0 ]] && grep -q 'Rollback abgeschlossen' <<<"$out" && cmp -s "$stack/compose.yaml" "$state/compose.yaml" \
   && [[ $(head -1 <<<"$r") == "$be" ]] && grep -qx 'HEATING_CONTROL_WRITE=false' <<<"$r" && grep -qx 'HEATING_CONTROL_P0=true' <<<"$r" \
   && grep -qx "FAMILY_BACKEND_IMAGE=$be" "$stack/.env" && grep -qx "FAMILY_HEATING_CONTROL_TOKEN=$tok2" <<<"$r"; then
  ok 'rollback setzt nur die Images der Sicherung, Heizungswerte der Sicherung (WRITE=true) werden nie übernommen'
else ko 'rollback Images' "$out"; fi
new_stack ghcr; mk_backup "$tok2"; args=(rollback "$b"); run
expect_refused 'rollback verweigert Sicherung ohne Digest-Images (adopt-Sicherung)' 'keine Digest-Images'
new_stack ghcr; mk_backup "" images; args=(rollback "$b"); run; r=$(running backend)
[[ $rc == 0 && $(head -1 <<<"$r") == "$be" ]] && grep -qx "FAMILY_HEATING_CONTROL_TOKEN=$tok2" <<<"$r" \
  && ok 'rollback übernimmt keine Tokens aus der Sicherung' || ko 'rollback Token' "$out"
new_stack ghcr; mkdir -p "$stack/.deploy-backups"; b=$(mktemp -d "$stack/.deploy-backups/empty.XXXX"); args=(rollback "$b"); run; expect_refused 'rollback verweigert unvollständige Sicherung' 'unvollständig'
new_stack ghcr FAMILY_FRONTEND_IMAGE="$fe" FAMILY_BACKEND_IMAGE="$be"; mk_backup "$tok2"; mv "$b" "$stack/elsewhere"
args=(rollback "$stack/elsewhere"); run; expect_refused 'rollback nur aus <stack>/.deploy-backups/' 'nur aus'
args=(rollback "$stack/.deploy-backups/../elsewhere"); run; expect_refused 'rollback verweigert ../-Ausbruch' 'nur aus'

echo '== 7b. Betriebsart aus der Betreiberdatei (family-heating), nie durch ein Deployment'
modes=$work/modes; mkdir -p "$modes"
set_mode(){ printf '%s\n' "$1" > "$modes/heating-mode"; chmod 644 "$modes/heating-mode"; modefile=$modes/heating-mode; }
locked_compose(){ setflag "$stack/compose.yaml" HEATING_CONTROL_P0 "'false'"; cp "$stack/compose.yaml" "$state/compose.yaml"; }
released_compose(){ # P0=false, WRITE=true, RELEASE=approved, release file and read-only mount
  setflag "$stack/compose.yaml" HEATING_CONTROL_P0 "'false'"; setflag "$stack/compose.yaml" HEATING_CONTROL_WRITE "'true'"
  setflag "$stack/compose.yaml" HEATING_CONTROL_RELEASE approved
  python3 -I - "$stack/compose.yaml" "$modes" "${1:-}" <<'PY'
import re,sys
p,src,nomount=sys.argv[1:]; s=open(p).read()
s,n=re.subn(r"(?m)^(      HEATING_CONTROL_RELEASE: .*\n)",r"\1      HEATING_RELEASE_FILE: /run/family/heating-mode\n",s); assert n==1
if not nomount:
  s,n=re.subn(r"(?m)^(  backend:\n(?:    .*\n)*?)(    environment:\n)",lambda m:m.group(1)+"    volumes:\n      - "+src+":/run/family:ro\n"+m.group(2),s); assert n==1
open(p,"w").write(s)
PY
  cp "$stack/compose.yaml" "$state/compose.yaml"; }
new_stack ghcr; set_mode locked; args=(check); run
expect_refused 'Betriebsart locked, Compose noch P0: Abbruch' 'Sperrmodus der Betriebsart locked'
new_stack ghcr; set_mode released; args=(check); run
expect_refused 'Betriebsart released, Compose gesperrt: Abbruch' 'Sperrmodus der Betriebsart released'
new_stack ghcr; released_compose; modefile=$work/no-mode-file; args=(check); run
expect_refused 'freigegebene Compose ohne Betreiberdatei: Abbruch' 'Sperrmodus der Betriebsart p0'
new_stack ghcr; set_mode bogus; args=(check); run; expect_refused 'unbekannte Betriebsart: Abbruch' 'unbekannte Betriebsart'
new_stack ghcr; set_mode p0; chmod 664 "$modes/heating-mode"; args=(check); run
expect_refused 'Betreiberdatei für andere schreibbar: Abbruch' 'nur für root schreibbar'
new_stack ghcr; rm -f "$modes/heating-mode"; ln -s "$work/no-mode-file" "$modes/heating-mode"; modefile=$modes/heating-mode; args=(check); run
expect_refused 'Betreiberdatei als Symlink: Abbruch' 'keine reguläre Datei'; rm -f "$modes/heating-mode"
new_stack ghcr FAMILY_FRONTEND_IMAGE="$fe" FAMILY_BACKEND_IMAGE="$be"; set_mode p0; args=(check); run
[[ $rc == 0 ]] && grep -q 'Betriebsart p0' <<<"$out" && unchanged && ok 'Betreiberdatei p0 entspricht dem heutigen Sperrmodus' || ko 'p0-Datei' "$out"
new_stack ghcr; set_mode locked; locked_compose; args=(deploy "$fe" "$be"); run; r=$(running backend)
[[ $rc == 0 ]] && grep -q 'Heizungsbetriebsart unverändert: locked' <<<"$out" && grep -qx 'HEATING_CONTROL_P0=false' <<<"$r" \
  && grep -qx 'HEATING_CONTROL_WRITE=false' <<<"$r" && cmp -s "$stack/compose.yaml" "$state/compose.yaml" && [[ $(<"$modes/heating-mode") == locked ]] \
  && ok 'locked: Deployment behält P0=false/WRITE=false und die Betreiberdatei' || ko 'locked deploy' "$out"
new_stack ghcr FAMILY_FRONTEND_IMAGE="$fe" FAMILY_BACKEND_IMAGE="$be"; set_mode locked; locked_compose; mk_backup "$tok2"
printf 'FAMILY_FRONTEND_IMAGE=%s\nFAMILY_BACKEND_IMAGE=%s\n' "$rc4_fe" "$rc4_be" >> "$b/.env"
args=(deploy "$rc4_fe" "$rc4_be"); run; expect_refused 'locked: Tag-Referenzen werden verweigert' 'kein Digest'
new_stack ghcr; set_mode released; released_compose; args=(deploy "$fe" "$be"); run; r=$(running backend)
[[ $rc == 0 ]] && grep -q 'Heizungsbetriebsart unverändert: released' <<<"$out" && grep -qx 'HEATING_CONTROL_WRITE=true' <<<"$r" \
  && grep -qx 'HEATING_RELEASE_FILE=/run/family/heating-mode' <<<"$r" && cmp -s "$stack/compose.yaml" "$state/compose.yaml" \
  && [[ $(<"$modes/heating-mode") == released ]] && ok 'released: Deployment hält die Freigabe, ändert sie aber nicht' || ko 'released deploy' "$out"
new_stack ghcr; set_mode released; released_compose nomount; args=(check); run
expect_refused 'released ohne Mount der Betreiberdatei: Abbruch' 'Mount'
new_stack ghcr; set_mode released; released_compose; python3 -I - "$state/images.json" "$be" <<'PY'
import json,sys
p,be=sys.argv[1:]; d=json.load(open(p)); d[be]["labels"].pop("de.skords.family.heating-contract"); json.dump(d,open(p,"w"))
PY
args=(deploy "$fe" "$be"); run # pull is needed to read the label; nothing may be started or changed
[[ $rc != 0 ]] && grep -q 'Heizungsvertrag' <<<"$out" && unchanged && ! called 'compose .* up' \
  && ok 'released: Backend ohne Heizungsvertrag 2 wird verweigert (auch als Rollback), nichts gestartet' || ko 'released Vertrag' "$out"
new_stack ghcr; set_mode released; released_compose; args=(deploy "$fe" "$be"); run FAKE_UNHEALTHY=1; r=$(running backend)
[[ $rc != 0 ]] && grep -q 'zurückgerollt' <<<"$out" && unchanged && [[ $(<"$modes/heating-mode") == released ]] \
  && ok 'released: automatisches Rollback lässt Betriebsart und Compose unverändert' || ko 'released auto-rollback' "$out"
modefile=$work/no-mode-file

echo '== 7c. family-heating: Freigabe und Notabschaltung unabhängig vom Deployment'
heating="$repo/deploy/sleipnir/family-heating"
hrun(){ out=$(cd "$work" && env FAKE_STATE="$state" FAMILY_STACK_DIR="$stack" FAMILY_HEATING_MODE_FILE="$modes/heating-mode" \
  FAMILY_HEATING_TEST=1 FAMILY_LOCK_WAIT=5 "${henv[@]}" bash "$heating" "$@" 2>&1); rc=$?; henv=(); }
henv=()
flag(){ grep -E "^      $1: " "$stack/compose.yaml" | sed -E 's/^ +[A-Z_0-9]+: //'; }
new_stack ghcr FAMILY_FRONTEND_IMAGE="$fe" FAMILY_BACKEND_IMAGE="$be"; rm -f "$modes/heating-mode"; hrun lock
[[ $rc == 0 ]] && grep -q 'Bereits gesperrt (P0' <<<"$out" && unchanged && [[ ! -e $modes/heating-mode ]] \
  && ok 'lock in P0: nichts zu tun, nichts geändert' || ko 'lock p0' "$out"
args=(deploy "$fe" "$be"); modefile=$modes/heating-mode; run; henv=(FAMILY_HEATING_CONFIRM=nein); hrun release
[[ $rc != 0 ]] && grep -q 'Nicht bestätigt' <<<"$out" && [[ $(flag HEATING_CONTROL_WRITE) == "'false'" && ! -e $modes/heating-mode ]] \
  && ok 'release ohne Bestätigung: nichts geändert' || ko 'release unbestätigt' "$out"
henv=(FAMILY_HEATING_CONFIRM=FREIGEBEN); hrun release; r=$(running backend)
if [[ $rc == 0 ]] && [[ $(<"$modes/heating-mode") == released && $(flag HEATING_CONTROL_WRITE) == "'true'" && $(flag HEATING_CONTROL_RELEASE) == approved ]] \
   && [[ $(flag HEATING_CONTROL_P0) == "'false'" ]] && grep -q "$modes:/run/family:ro" "$stack/compose.yaml" \
   && grep -qx 'HEATING_CONTROL_WRITE=true' <<<"$r" && grep -qx 'HEATING_RELEASE_FILE=/run/family/heating-mode' <<<"$r" \
   && cmp -s "$stack/.env" "$state/.env"; then ok 'release: Betreiberdatei, Compose-Flags, Mount und laufendes Backend freigegeben, .env unverändert'
else ko 'release' "$out"; fi
cp "$stack/compose.yaml" "$state/compose.yaml"; args=(check); run
[[ $rc == 0 ]] && grep -q 'Betriebsart released' <<<"$out" && ok 'deploy.sh check akzeptiert die Freigabe von family-heating' || ko 'check nach release' "$out"
args=(deploy "$fe" "$be"); run
[[ $rc == 0 ]] && grep -q 'läuft bereits gesund (Betriebsart released)' <<<"$out" && [[ $(<"$modes/heating-mode") == released ]] \
  && ok 'Deployment im freigegebenen Betrieb: idempotent, Freigabe unverändert' || ko 'deploy nach release' "$out"
hrun lock; r=$(running backend)
if [[ $rc == 0 ]] && [[ $(<"$modes/heating-mode") == locked && $(flag HEATING_CONTROL_WRITE) == "'false'" && $(flag HEATING_CONTROL_RELEASE) == disabled ]] \
   && [[ $(flag HEATING_CONTROL_P0) == "'false'" ]] && grep -qx 'HEATING_CONTROL_WRITE=false' <<<"$r" && grep -q 'wirksam binnen 2 s' <<<"$out"; then
  ok 'lock: Betreiberdatei sofort locked, danach Flags und Backend gesperrt, P0 bleibt aus (Status und Belege laufen weiter)'
else ko 'lock' "$out"; fi
cp "$stack/compose.yaml" "$state/compose.yaml"; args=(check); run
[[ $rc == 0 ]] && grep -q 'Betriebsart locked' <<<"$out" && ok 'deploy.sh check akzeptiert die Notabschaltung' || ko 'check nach lock' "$out"
hrun status; [[ $rc == 0 ]] && grep -q 'konsistent: locked' <<<"$out" && ok 'status: konsistent' || ko 'status' "$out"
printf 'released\n' > "$modes/heating-mode"; hrun status
[[ $rc != 0 ]] && grep -q 'WIDERSPRUCH' <<<"$out" && ok 'status meldet Widerspruch zwischen Datei und Backend' || ko 'status Widerspruch' "$out"
printf 'locked\n' > "$modes/heating-mode"; henv=(FAKE_OBSERVE_OK=f); hrun observe
[[ $rc != 0 ]] && grep -q 'P0 ist danach nicht mehr möglich' <<<"$out" && [[ $(<"$modes/heating-mode") == locked ]] \
  && ok 'observe verweigert die Rückkehr nach P0, sobald es Aufträge gab' || ko 'observe' "$out"
new_stack ghcr; set_mode locked; locked_compose; henv=(FAMILY_HEATING_CONFIRM=FREIGEBEN); hrun release
[[ $rc != 0 ]] && grep -q 'Heizungsvertrag' <<<"$out" && [[ $(<"$modes/heating-mode") == locked ]] && unchanged \
  && ok 'release verweigert ein laufendes Backend ohne Heizungsvertrag 2' || ko 'release ohne Vertrag' "$out"
modefile=$work/no-mode-file

echo '== 8. Dockhand-Secrets / nicht gesetzte Variablen'
for mode in check deploy; do
  new_stack ghcr; grep -v '^CALDAV_PASS=' "$stack/.env" > "$stack/.env.t"; mv "$stack/.env.t" "$stack/.env"; chmod 600 "$stack/.env"; cp -p "$stack/.env" "$state/"
  if [[ $mode == check ]]; then args=(check); else args=(deploy "$fe" "$be"); fi
  run; expect_refused "$mode verweigert nicht gesetzte Variable (z. B. Dockhand-Secret), nennt nur den Namen" 'Nicht gesetzte Compose-Variablen: CALDAV_PASS'
done

echo '== 9. deploy: Pull-Fehler, Wiederholung, Funktionsprüfung, Sperre'
new_stack ghcr; args=(deploy "$fe" "ghcr.io/skords83/family-backend@sha256:$(printf '9%.0s' {1..64})"); run
[[ $rc != 0 ]] && grep -q 'nicht ladbar. Nichts geändert' <<<"$out" && unchanged && ! called 'compose .* up|pg_dump' \
  && ok 'fehlgeschlagener Image-Pull: Abbruch vor Backup und Wechsel' || ko 'Pull-Fehler' "$out"
new_stack ghcr; args=(deploy "$fe" "$be"); run; run
n=$(ls -d "$stack"/.deploy-backups/*-aaaaaaa 2>/dev/null | wc -l)
[[ $rc == 0 ]] && grep -q 'läuft bereits gesund und gesperrt' <<<"$out" && [[ $n == 1 ]] \
  && ok 'erneutes Deployment derselben Version: nichts geändert, kein zweites Backup' || ko "Wiederholung (Backups $n)" "$out"
new_stack ghcr; args=(deploy "$fe" "$be"); run FAKE_LOCK_OPEN=1
[[ $rc != 0 ]] && grep -q 'Funktionsprüfung' <<<"$out" && grep -q 'zurückgerollt' <<<"$out" && unchanged \
  && ok 'fehlgeschlagene Funktionsprüfung (Sperre/Erreichbarkeit): Rollback' || ko 'Funktionsprüfung' "$out"
new_stack ghcr; args=(deploy "$fe" "$be"); run FAKE_QUEUE_AFTER_UP=1
[[ $rc != 0 ]] && grep -q 'Warteschlange' <<<"$out" && grep -q 'zurückgerollt' <<<"$out" && unchanged \
  && ok 'veränderte Heizungs-Warteschlange nach dem Start: Rollback' || ko 'Warteschlange' "$out"
new_stack ghcr; args=(deploy "$fe" "$be"); exec 8>"$stack/.deploy.lock"; flock 8; run; exec 8>&-
expect_refused 'gleichzeitiges Deployment: zweiter Lauf bricht vor jeder Änderung ab' 'anderes Deployment'

new_stack ghcr; mkdir -p "$stack/.deploy-backups"
for i in 01 02 03 04; do mkdir "$stack/.deploy-backups/20260101T0000${i}Z-0000000"; done; mkdir "$stack/.deploy-backups/20260101T000000Z-adopt"
args=(deploy "$fe" "$be"); run FAMILY_KEEP_BACKUPS=3
left=$(ls "$stack/.deploy-backups" | paste -sd' ')
[[ $rc == 0 && $left == "20260101T000000Z-adopt 20260101T000003Z-0000000 20260101T000004Z-0000000 "*-aaaaaaa ]] \
  && ok 'Aufbewahrung: nur die neuesten Deploy-Backups bleiben, adopt-Sicherung bleibt' || ko "Aufbewahrung ($left)" "$out"

echo '== 10. version, adopt (Tag-Compose aus Dockhand -> Digests)'
args=(version); run
[[ $rc == 0 && $out == "$(sha256sum "$deploy" | cut -d' ' -f1)" ]] && ok 'version liefert sha256 des Skripts' || ko version "$out"
new_stack tag; args=(adopt); run
[[ $rc == 0 ]] && grep -q 'Probelauf' <<<"$out" && grep -qx "FAMILY_BACKEND_IMAGE=$be" <<<"$out" && unchanged \
  && ok 'adopt-Probelauf zeigt Diff und Digests, ändert nichts' || ko 'adopt Probelauf' "$out"
args=(adopt --apply); run
if [[ $rc == 0 ]] && grep -q 'FAMILY_BACKEND_IMAGE:?' "$stack/compose.yaml" && grep -qx "FAMILY_FRONTEND_IMAGE=$fe" "$stack/.env" \
   && ! grep -q 'pull_policy: always' "$stack/compose.yaml" && [[ $(diff "$state/.env" "$stack/.env" | grep -c '^>') == 2 ]] \
   && [[ $(diff "$state/.env" "$stack/.env" | grep -c '^<') == 0 ]] \
   && [[ $(stat -c %a "$stack/.env") == 600 ]] && ! called 'compose .* up' && ls "$stack"/.deploy-backups/*-adopt/.env >/dev/null; then
  ok 'adopt --apply: nur Image-Zeilen/pull_policy, 2 neue .env-Zeilen, Sicherung, kein Neustart'
else ko 'adopt apply' "$out"; fi
args=(deploy "$fe" "$be"); run
[[ $rc == 0 ]] && grep -q 'läuft bereits' <<<"$out" && ok 'nach adopt: laufende Version wird als aktuell erkannt' || ko 'nach adopt' "$out"
new_stack tag; sed -i 's|ghcr.io/skords83/family-frontend:main-aaaaaaa|docker.io/evil/frontend:1|' "$stack/compose.yaml"; cp -p "$stack/compose.yaml" "$state/"
args=(adopt --apply); run; [[ $rc != 0 ]] && unchanged && ok 'adopt verweigert fremdes Image' || ko 'adopt fremdes Image' "$out"
new_stack tag; setflag "$stack/compose.yaml" HEATING_CONTROL_WRITE "'true'"; cp -p "$stack/compose.yaml" "$state/"
args=(adopt --apply); run; expect_refused 'adopt verweigert entsperrte Heizung' 'Sperrmodus'

echo '== 11. SSH-Forced-Command family-deploy-ssh'
printf '#!/bin/bash\nprintf "%%s\\n" "$*" > "$FAKE_SUDO_LOG"\n' > "$work/bin/sudo"; chmod +x "$work/bin/sudo"
ssh_cmd(){ : > "$work/sudo.log"; out=$(SSH_ORIGINAL_COMMAND="$1" FAKE_SUDO_LOG="$work/sudo.log" bash "$repo/deploy/sleipnir/family-deploy-ssh" 2>&1); rc=$?; got=$(cat "$work/sudo.log"); }
ssh_cmd "deploy $fe $be"; [[ $rc == 0 && $got == "-n /usr/local/sbin/family-deploy deploy $fe $be" ]] && ok 'Forced Command reicht deploy mit Digests an sudo weiter' || ko 'ssh deploy' "$out $got"
ssh_cmd version; [[ $rc == 0 && $got == "-n /usr/local/sbin/family-deploy version" ]] && ok 'Forced Command: version' || ko 'ssh version' "$out"
for c in '' 'bash' 'rollback /tmp/x' 'adopt --apply' "deploy $fe" "deploy $fe $be extra" \
         "deploy ghcr.io/skords83/family-frontend:latest $be" "deploy $fe $be;id" 'check $(id)' "check && id" "deploy $be $fe"; do
  ssh_cmd "$c"; [[ $rc != 0 && -z $got ]] && ok "Forced Command verweigert: '${c:0:40}'" || ko "ssh erlaubt '$c'" "$out"
done

echo "== Ergebnis: $pass bestanden, $fail fehlgeschlagen"
[[ $fail == 0 ]]
