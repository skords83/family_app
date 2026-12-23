#!/bin/bash
# Container smoke test for the backend image against a disposable PostgreSQL.
# CI only. Everything runs on an internal Docker network without egress:
# no production API, no Node-RED, no radiator can be reached.
#   scripts/ci/smoke-backend.sh <image> <commit40> <postgres-image>
set -euo pipefail
[[ $# == 3 ]] || { sed -n 2,5p "$0"; exit 2; }
image=$1; rev=$2; pg_image=$3
repo=$(cd "$(dirname "$0")/../.." && pwd)
net=family-ci-$$
subnet=172.31.250
proxy=$subnet.2
rnd(){ head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=' | cut -c1-43; }
pg_pw=$(rnd); app_pw=$(rnd); mig_pw=$(rnd)
cleanup(){
  docker rm -f family-ci-pg-$$ family-ci-backend-$$ >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# 1. Image configuration and schema label
schema=$(grep -oE 'INSERT INTO public\.family_schema VALUES \(([0-9]+)\)' "$repo/backend/src/db/migration.ts" | grep -oE '[0-9]+' )
docker image inspect "$image" --format '{{json .}}' | python3 -I -c '
import json,sys
i=json.load(sys.stdin);c=i["Config"];L=c["Labels"];rev,schema=sys.argv[1:]
def check(ok,what):
  if not ok: raise SystemExit("FAIL "+what)
check(i["Architecture"]=="amd64" and i["Os"]=="linux","platform linux/amd64")
check(c["User"]=="1000:1000","non-root user 1000:1000")
check(L["org.opencontainers.image.revision"]==rev,"revision label")
check(L["de.skords.family.schema"]==schema,"schema label "+L.get("de.skords.family.schema","-")+" != migration "+schema)
env={e.split("=",1)[0]:e.split("=",1)[1] for e in c["Env"]}
check(not any(k.startswith("HEATING") or k in ("DATABASE_URL","JWT_SECRET") for k in env),"no heating flags or secrets baked into the image")
print("PASS Image-Konfiguration: amd64, 1000:1000, Schema "+schema+", keine Heizungs-Defaults im Image")
' "$rev" "$schema"

# 1b. Proposed compose fix TZ=Europe/Berlin, verified inside the real image (scratch, no zoneinfo:
#     Node resolves TZ through its bundled ICU data). Known calendar finding fails under UTC.
caltest(){ docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$repo/backend/test:/app/backend/test:ro" "$@" "$image" /usr/local/bin/node --test \
  --test-name-pattern='A deleted Friday' test/calendar-visibility.test.cjs >/dev/null 2>&1; }
tzprobe(){ docker run --rm --network none "$@" "$image" /usr/local/bin/node -e \
  "const d=new Date(Date.UTC(2026,11,23,23,30));process.stdout.write(Intl.DateTimeFormat().resolvedOptions().timeZone+' '+d.getDate()+' '+d.getHours())"; }
[[ $(tzprobe) == 'UTC 23 23' ]] || { echo "FAIL TZ-Probe ohne TZ: $(tzprobe)"; exit 1; }
[[ $(tzprobe -e TZ=Europe/Berlin) == 'Europe/Berlin 24 0' ]] || { echo "FAIL TZ-Probe Europe/Berlin: $(tzprobe -e TZ=Europe/Berlin)"; exit 1; }
if caltest; then echo 'INFO Kalendertest besteht jetzt auch ohne TZ (Befund behoben?)'; else echo 'PASS Kalenderbefund ohne TZ reproduziert (wie Produktion heute)'; fi
caltest -e TZ=Europe/Berlin || { echo 'FAIL Kalendertest mit TZ=Europe/Berlin im Image'; exit 1; }
echo 'PASS TZ=Europe/Berlin wirkt im scratch-Image (ICU) und behebt den Kalenderbefund'

# 2. Disposable database, set up exactly like production (RC3 bootstrap, separate roles)
docker network create --internal --subnet $subnet.0/24 "$net" >/dev/null
docker run -d --name family-ci-pg-$$ --network "$net" --ip $subnet.5 \
  -e POSTGRES_DB=family_organizer -e POSTGRES_USER=family -e POSTGRES_PASSWORD="$pg_pw" "$pg_image" >/dev/null
for i in $(seq 1 60); do docker exec family-ci-pg-$$ pg_isready -U family -d family_organizer -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
psql(){ docker exec -i family-ci-pg-$$ psql -X -q -v ON_ERROR_STOP=1 -U family -d family_organizer "$@"; }
psql < "$repo/backend/rc3/bootstrap.sql"
psql -c "ALTER ROLE family_migrate PASSWORD '$mig_pw'; ALTER ROLE family_app PASSWORD '$app_pw';"
db=postgresql://family_app:$app_pw@$subnet.5:5432/family_organizer
tok1=$(rnd); tok2=$(rnd)
locked=(-e NODE_ENV=production -e PORT=3001 -e DATABASE_URL="$db" -e JWT_SECRET="$(rnd)"
  -e CORS_ORIGIN=https://family.skords.de -e TRUSTED_PROXY_IP=$proxy -e FAMILY_TELEMETRY_TOKEN="$tok1"
  -e HEATING_SOURCE=loki -e HEATING_CONTROL_P0=true -e HEATING_CONTROL_ENABLED=false
  -e HEATING_CONTROL_WRITE=false -e FAMILY_HEATING_CONTROL_TOKEN= -e HEATING_CONTROL_RELEASE=disabled
  -e DONETICK_ENABLED=false)
hardening=(--network "$net" --read-only --cap-drop ALL --security-opt no-new-privileges:true --tmpfs /tmp:size=32m,nosuid,nodev,noexec --pids-limit 128 --memory 512m)

# 3. The runtime role cannot start on an unmigrated database
c=$(docker run -d "${hardening[@]}" "${locked[@]}" "$image")
code=$(timeout 60 docker wait "$c" || echo timeout); docker logs "$c" 2>&1 | tail -3; docker rm -f "$c" >/dev/null
[[ $code =~ ^[1-9][0-9]*$ ]] || { echo "FAIL Backend ohne Schema nicht beendet ($code)"; exit 1; }
echo 'PASS Laufzeitrolle verweigert Start ohne Migration'

# 4. Migration with the separate migration role (idempotent)
for run in 1 2; do
  docker run --rm "${hardening[@]}" -e DATABASE_URL=postgresql://family_migrate:$mig_pw@$subnet.5:5432/family_organizer \
    "$image" /usr/local/bin/node dist/db/migrate.js
done
[[ $(psql -tA -c 'SELECT max(version) FROM family_schema') == "$schema" ]]
echo "PASS Migration (2x, Schema $schema)"

# 5. Unsafe heating configurations are refused before the server listens
refuse(){ # <description> <env overrides...>
  local what=$1; shift
  c=$(docker run -d "${hardening[@]}" "${locked[@]}" "$@" "$image")
  code=$(timeout 60 docker wait "$c" || echo timeout); logs=$(docker logs "$c" 2>&1); docker rm -f "$c" >/dev/null
  [[ $code =~ ^[1-9][0-9]*$ ]] || { echo "$logs" | tail -5; echo "FAIL Start trotz $what ($code)"; exit 1; }
  echo "PASS verweigert: $what ($(grep -m1 -oE 'Error: .{0,80}' <<<"$logs" || echo "exit $code"))"
}
refuse 'WRITE=true ohne Freigabe' -e HEATING_CONTROL_WRITE=true
refuse 'P0=false + WRITE=true ohne Freigabe' -e HEATING_CONTROL_P0=false -e HEATING_CONTROL_WRITE=true -e HEATING_CONTROL_ENABLED=true -e FAMILY_HEATING_CONTROL_TOKEN="$tok2"
refuse 'ENABLED=true ohne v2-Token' -e HEATING_CONTROL_ENABLED=true
refuse 'veraltete Freigabe bei gesperrter Steuerung' -e HEATING_CONTROL_RELEASE=approved
refuse 'fehlende Heizungsflags' -e HEATING_CONTROL_P0= -e HEATING_CONTROL_ENABLED= -e HEATING_CONTROL_WRITE=

# 6. Production-like locked start, healthcheck from the image
docker run -d --name family-ci-backend-$$ --ip $subnet.10 "${hardening[@]}" "${locked[@]}" \
  --health-interval 2s --health-start-period 5s "$image" >/dev/null
wait_healthy(){
  for i in $(seq 1 90); do
    s=$(docker inspect family-ci-backend-$$ --format '{{.State.Health.Status}}')
    [[ $s == healthy ]] && return 0
    sleep 1
  done
  docker logs family-ci-backend-$$; echo "FAIL Healthcheck ($s)"; exit 1
}
wait_healthy
echo 'PASS Backend healthy (Laufzeitrolle, Schema geprüft)'

probe(){ # <source-ip> <method> <path> <expected-status> [bearer]
  docker run --rm --network "$net" --ip "$1" --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --entrypoint /usr/local/bin/node "$image" -e "
fetch('http://$subnet.10:3001$3',{method:'$2',headers:{'content-type':'application/json','x-forwarded-for':'192.0.2.7'${5:+,authorization:'Bearer $5'}},body:'$2'==='POST'?'{}':undefined,redirect:'manual'})
.then(r=>{if(r.status!==$4){console.error('$2 $3 from $1: '+r.status+' != $4');process.exit(1)}})
.catch(e=>{console.error(e.message);process.exit(1)})"
}
heating_checks(){
  probe $proxy GET /api/health 200
  probe $proxy POST /api/smarthome/v2/heating/sync 503 "$tok2"
  probe $proxy POST /api/smarthome/v2/heating/sync 503
  probe $subnet.3 GET /api/users 403
  probe $subnet.3 POST /api/smarthome/v2/heating/sync 403 "$tok2"
  [[ $(psql -tA -c 'SELECT count(*) FROM heating_commands') == 0 ]]
}
heating_checks
echo 'PASS Heizungssteuerung gesperrt: v2-Sync 503 (auch mit Token), keine Befehle in der Warteschlange, Direktzugriff 403'

# 7. Container restart keeps the lock and the (empty) persistent queue
docker restart family-ci-backend-$$ >/dev/null
wait_healthy
heating_checks
echo 'PASS nach Neustart: weiterhin gesperrt, Warteschlange unverändert'
echo "PASS Backend-Smoke $image"
