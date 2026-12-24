#!/bin/bash
# End-to-end test of deploy/sleipnir/deploy.sh with real Docker, CI only.
# Builds a throw-away copy of the production stack (RC4a fixture: same services, environment,
# heating flags, hardening, healthchecks; shorter healthcheck intervals), serves the tested
# images from a local registry under several "releases" and runs the real deployment paths:
# adopt of the tag-based Dockhand compose, success, idempotent re-deploy, Dockhand redeploy,
# failed pull, crashing and unhealthy releases with automatic rollback, concurrent deploys,
# manual rollback. Postgres data, .env and the heating lock are checked after every step.
#   scripts/ci/test-deploy-e2e.sh <frontend-image> <backend-image> <postgres-image>
set -euo pipefail
[[ $# == 3 ]] || { sed -n 2,9p "$0"; exit 2; }
fe_src=$1; be_src=$2; pg_image=$3
repo=$(cd "$(dirname "$0")/../.." && pwd)
deploy=$repo/deploy/sleipnir/deploy.sh
registry_image=docker.io/library/registry:3@sha256:5632e29d4a6e320ed59c1a137df0eb5180f5902d27f737f7ff0e337b5c4efa04
work=$(mktemp -d); stack=$work/stack; mkdir -p "$stack"
reg=family-e2e-registry-$$
export FAMILY_STACK_DIR=$stack FAMILY_IMAGE_REPO=localhost:5000/skords83 FAMILY_WAIT_TIMEOUT=60
dc(){ (cd "$stack" && docker compose --project-name family "$@"); }
cleanup(){
  dc down -v --remove-orphans >/dev/null 2>&1 || true
  docker rm -f "$reg" >/dev/null 2>&1 || true
  docker network rm family_edge >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
pass=0
ok(){ echo "PASS $*"; pass=$((pass+1)); }
fail(){ echo "FAIL $*"; echo "----- letzte Ausgabe"; tail -25 "$work/out" 2>/dev/null; dc ps -a 2>/dev/null; exit 1; }
rnd(){ head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=' | cut -c1-43; }
run(){ set +e; bash "$deploy" "$@" > "$work/out" 2>&1; rc=$?; set -e; sed 's/^/     | /' "$work/out"; }

# 1. Releases in a local registry --------------------------------------------------------------
docker run -d --name "$reg" -p 127.0.0.1:5000:5000 "$registry_image" >/dev/null
for i in $(seq 1 30); do curl -fsS http://127.0.0.1:5000/v2/ >/dev/null 2>&1 && break; sleep 1; done
rev(){ printf "$1%.0s" {1..40}; }
publish(){ # <name> <fe-extra-dockerfile-lines> <be-extra-dockerfile-lines> <revision>
  local n=$1 r=$4 s src extra ref
  for s in frontend backend; do
    if [[ $s == frontend ]]; then src=$fe_src; extra=$2; else src=$be_src; extra=$3; fi
    ref=$FAMILY_IMAGE_REPO/family-$s:$n
    printf 'FROM %s\nLABEL org.opencontainers.image.revision=%s\n%b\n' "$src" "$r" "$extra" \
      | docker build -q -t "$ref" - >/dev/null
    docker push -q "$ref" >/dev/null
    docker image inspect "$ref" --format '{{range .RepoDigests}}{{println .}}{{end}}' | grep -m1 "^$FAMILY_IMAGE_REPO/family-$s@sha256:"
  done
}
mapfile -t v1 < <(publish v1 '' '' "$(rev 1)")
mapfile -t v2 < <(publish v2 '' '' "$(rev 2)")
mapfile -t crash < <(publish crash '' 'ENTRYPOINT ["/usr/local/bin/node","-e","process.exit(3)"]' "$(rev 3)")
mapfile -t hang < <(publish hang '' 'ENTRYPOINT ["/usr/local/bin/node","-e","setInterval(()=>{},1e9)"]' "$(rev 4)")
[[ ${#v1[@]} == 2 && ${#v2[@]} == 2 && ${#crash[@]} == 2 && ${#hang[@]} == 2 ]] || fail 'Registry-Releases'
ok 'Releases v1, v2, crash, hang in lokaler Registry (Digests)'

# 2. Production-like stack, tag-based as currently edited in Dockhand ---------------------------
python3 -I - "$repo/scripts/ci/deploy-guard/rc4a-compose.yaml" "$pg_image" "$FAMILY_IMAGE_REPO" > "$stack/compose.yaml" <<'EOF'
import sys
src,pg,repo=sys.argv[1:]
s=open(src).read()
for a,b in [("    image: postgres:16-alpine\n    pull_policy: never",f"    image: {pg}\n    pull_policy: missing"),
            ("    image: localhost/family-backend-rc4:3dfeb4cc2a39ea9388c1cb4ae6c3fb553bf09f80\n    pull_policy: never",
             f"    image: {repo}/family-backend:v1\n    pull_policy: always"),
            ("    pull_policy: never\n    image: localhost/family-frontend-static:rc4a-1",
             f"    pull_policy: always\n    image: {repo}/family-frontend:v1"),
            ("      interval: 20s","      interval: 2s"),("      start_period: 45s","      start_period: 5s"),
            ("      interval: 10s\n      timeout: 4s","      interval: 2s\n      timeout: 4s"),
            ("      start_period: 15s","      start_period: 3s"),
            ("      interval: 10s\n      timeout: 5s","      interval: 2s\n      timeout: 5s")]:
  assert s.count(a)==1,a; s=s.replace(a,b)
print(s,end="")
EOF
app_pw=$(rnd); tok1=$(rnd); tok2=$(rnd)
{
  echo "POSTGRES_PASSWORD=$(rnd)"; echo "FAMILY_APP_PASSWORD_URI=$app_pw"; echo "JWT_SECRET=$(rnd)"
  echo "FAMILY_TELEMETRY_TOKEN=$tok1"; echo "FAMILY_HEATING_CONTROL_TOKEN=$tok2"
  grep -oE '\$\{[A-Z_][A-Z0-9_]*\}' "$stack/compose.yaml" | tr -d '${}' | sort -u | sed 's/$/=/'
} > "$stack/.env"
chmod 600 "$stack/.env"
docker network create family_edge >/dev/null
dc up -d --wait postgres >/dev/null
psql(){ dc exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U family -d family_organizer "$@"; }
psql < "$repo/backend/rc3/bootstrap.sql" >/dev/null
mig_pw=$(rnd); psql -c "ALTER ROLE family_migrate PASSWORD '$mig_pw'; ALTER ROLE family_app PASSWORD '$app_pw';"
docker run --rm --network family_family_net -e DATABASE_URL="postgresql://family_migrate:$mig_pw@postgres:5432/family_organizer" \
  "$FAMILY_IMAGE_REPO/family-backend:v1" /usr/local/bin/node dist/db/migrate.js >/dev/null
psql -c 'CREATE TABLE public.e2e_marker(v text); INSERT INTO public.e2e_marker VALUES ($$bleibt$$);'
dc up -d --wait >/dev/null || fail 'Ausgangsstack startet nicht'
pg_id=$(dc ps -q postgres)
secrets_hash(){ grep -vE '^FAMILY_(FRONTEND|BACKEND)_IMAGE=' "$stack/.env" | sha256sum; }
secrets0=$(secrets_hash)
ok 'Produktionsnaher Stack (Tag-Compose, P0-Modus mit v2-Token, migrierte DB) läuft'

invariants(){ # <expected-fe-digest> <expected-be-digest> <step>
  local s id want
  for s in frontend backend; do
    id=$(dc ps -q $s); [[ -n $id ]] || fail "$3: $s läuft nicht"
    [[ $(docker inspect "$id" --format '{{.State.Health.Status}}') == healthy ]] || fail "$3: $s nicht healthy"
    if [[ $s == frontend ]]; then want=$1; else want=$2; fi
    [[ $(docker inspect "$id" --format '{{.Image}}') == "$(docker image inspect "$want" --format '{{.Id}}')" ]] || fail "$3: $s falsches Image"
  done
  env=$(docker inspect "$(dc ps -q backend)" --format '{{range .Config.Env}}{{println .}}{{end}}')
  for kv in HEATING_CONTROL_P0=true HEATING_CONTROL_ENABLED=true HEATING_CONTROL_WRITE=false \
            HEATING_CONTROL_RELEASE=disabled HEATING_SOURCE=loki "FAMILY_HEATING_CONTROL_TOKEN=$tok2" "FAMILY_TELEMETRY_TOKEN=$tok1"; do
    grep -qx -- "$kv" <<<"$env" || fail "$3: Heizungs-/Token-Einstellung ${kv%%=*} verändert"
  done
  [[ $(dc ps -q postgres) == "$pg_id" ]] || fail "$3: PostgreSQL wurde neu erstellt"
  [[ $(psql -tA -c 'SELECT v FROM public.e2e_marker') == bleibt ]] || fail "$3: Datenbankinhalt verändert"
  if [[ $(psql -tA -c "SELECT to_regclass('public.heating_commands') IS NOT NULL") == t ]]; then
    [[ $(psql -tA -c 'SELECT count(*) FROM public.heating_commands') == 0 ]] || fail "$3: Heizungsbefehle in der Warteschlange"
  fi
  [[ $(secrets_hash) == "$secrets0" ]] || fail "$3: .env außerhalb der Image-Zeilen verändert"
  dc exec -T frontend /usr/local/bin/node -e "fetch('http://backend:3001/api/users').then(r=>process.exit(r.status===403?0:1),()=>process.exit(1))" \
    || fail "$3: Direktzugriff auf das Backend nicht gesperrt"
}

# 3. adopt: tag compose -> FAMILY_*_IMAGE digests, without restart -------------------------------
ids0=$(dc ps -q backend frontend | sort)
run adopt; [[ $rc == 0 ]] && grep -q Probelauf "$work/out" || fail 'adopt Probelauf'
run adopt --apply; [[ $rc == 0 ]] || fail 'adopt --apply'
[[ $(dc ps -q backend frontend | sort) == "$ids0" ]] || fail 'adopt hat Container neu gestartet'
grep -qx "FAMILY_BACKEND_IMAGE=${v1[1]}" "$stack/.env" || fail 'adopt: Digest des laufenden Backends fehlt'
run check; [[ $rc == 0 ]] && grep -q 'Compose nutzt FAMILY_\*_IMAGE' "$work/out" || fail 'check nach adopt'
invariants "${v1[0]}" "${v1[1]}" adopt
ok 'adopt pinnt die laufenden Images als Digests, ohne Neustart; check grün'

# 4. Regular deployment, then the same version again ----------------------------------------------
run deploy "${v2[@]}"; [[ $rc == 0 ]] && grep -q 'Deployment 2222222 aktiv' "$work/out" || fail 'Deployment v2'
invariants "${v2[0]}" "${v2[1]}" 'deploy v2'
ok 'Deployment v2: gesund, Heizung gesperrt, DB/Volumes/.env erhalten'
backups=$(ls "$stack/.deploy-backups" | wc -l)
ids=$(dc ps -q backend frontend | sort)
run deploy "${v2[@]}"; [[ $rc == 0 ]] && grep -q 'läuft bereits' "$work/out" || fail 'erneutes Deployment'
[[ $(ls "$stack/.deploy-backups" | wc -l) == "$backups" && $(dc ps -q backend frontend | sort) == "$ids" ]] || fail 'erneutes Deployment hat etwas verändert'
ok 'Erneutes Deployment derselben Version: kein Neustart, kein Backup'

# 5. Dockhand redeploy ("Pull images" = up --pull always) uses the same .env --------------------
dc --env-file .env -f compose.yaml up -d --pull always --wait >/dev/null || fail 'Dockhand-Redeploy'
invariants "${v2[0]}" "${v2[1]}" 'Dockhand-Redeploy'
[[ $(dc ps -q backend frontend | sort) == "$ids" ]] || fail 'Dockhand-Redeploy hat Container neu erstellt'
ok 'Dockhand-Redeploy mit Pull: gleiche Version, keine Neuerstellung'

# 6. Failures ---------------------------------------------------------------------------------------
run deploy "${v2[0]}" "$FAMILY_IMAGE_REPO/family-backend@sha256:$(printf 'e%.0s' {1..64})"
[[ $rc != 0 ]] && grep -q 'nicht ladbar' "$work/out" && [[ $(dc ps -q backend frontend | sort) == "$ids" ]] || fail 'Pull-Fehler'
invariants "${v2[0]}" "${v2[1]}" 'Pull-Fehler'
ok 'Fehlgeschlagener Image-Pull: Abbruch, nichts verändert'
run deploy "${crash[@]}"; [[ $rc != 0 ]] && grep -q zurückgerollt "$work/out" || fail 'Crash-Release'
invariants "${v2[0]}" "${v2[1]}" 'Crash-Release'
ok 'Fehlgeschlagener Containerstart: automatisches Rollback auf v2'
run deploy "${hang[@]}"; [[ $rc != 0 ]] && grep -q zurückgerollt "$work/out" || fail 'Unhealthy-Release'
invariants "${v2[0]}" "${v2[1]}" 'Unhealthy-Release'
ok 'Fehlgeschlagener Healthcheck: automatisches Rollback auf v2'

# 7. Two releases at once: exactly one runs, the other stops before any change -------------------
(r=0; bash "$deploy" deploy "${v1[@]}" > "$work/a" 2>&1 || r=$?; echo $r > "$work/a.rc") &
(r=0; sleep 1; bash "$deploy" deploy "${v1[@]}" > "$work/b" 2>&1 || r=$?; echo $r > "$work/b.rc") &
wait
rcs=$(cat "$work/a.rc" "$work/b.rc" | sort | paste -sd' ')
[[ $rcs == '0 1' ]] && cat "$work/a" "$work/b" | grep -q 'anderes Deployment' || { cat "$work/a" "$work/b"; fail "Parallele Deployments ($rcs)"; }
invariants "${v1[0]}" "${v1[1]}" 'parallel'
ok 'Gleichzeitige Releases: Sperre lässt genau eines laufen'

# 8. Manual rollback to the backup taken before the v1 deployment (= v2) --------------------------
b=$(ls -d "$stack"/.deploy-backups/*-1111111 | tail -1)
run rollback "$b"; [[ $rc == 0 ]] || fail 'Rollback'
invariants "${v2[0]}" "${v2[1]}" rollback
ok 'Manuelles Rollback aus .deploy-backups: v2 läuft wieder'

echo "== Ergebnis: $pass bestanden"
