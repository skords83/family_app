#!/bin/bash
# Family stack on Sleipnir: switch to immutable GHCR digests, with backup and automatic rollback.
# Runs on Sleipnir (piped over SSH by .github/workflows/release.yml, or by hand).
#
#   deploy.sh check                         read-only: heating lock, images, schema, health
#   deploy.sh deploy <frontend@sha256:…> <backend@sha256:…>
#   deploy.sh rollback <backup-dir>         restore compose + .env of a backup, then up --wait
#
# Requirements (see docs/ci-cd.md): the stack compose uses ${FAMILY_FRONTEND_IMAGE} and
# ${FAMILY_BACKEND_IMAGE} (deploy/sleipnir/compose.proposal.diff). The script
#   - never changes heating flags, Node-RED, Traefik, volumes or the database schema,
#   - refuses to run unless the rendered backend config keeps heating control locked,
#   - refuses images whose schema label differs from the database (no implicit migration),
#   - refuses frontend/backend images from different commits,
#   - backs up compose, .env, previous image digests and a pg_dump before switching,
#   - rolls back to the backup if the stack does not become healthy.
set -euo pipefail
umask 077
STACK=${FAMILY_STACK_DIR:-/var/lib/docker/volumes/docker_dockhand_data/_data/stacks/Sleipnir/family}
OWNER=skords83
cd "$STACK"
dc(){ docker compose --project-name family "$@"; }
log(){ printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }
die(){ log "STOP $*"; exit 1; }
exec </dev/null # no child may read from the SSH session
compose_file=$(ls compose.yaml compose.yml docker-compose.yaml docker-compose.yml 2>/dev/null | head -1 || true)
[[ -n $compose_file && -f .env ]] || die "Compose-Datei oder .env fehlt in $STACK"

exec 9>"$STACK/.deploy.lock"
flock -n 9 || die 'Ein anderes Deployment läuft.'

# Rendered config: heating lock, image variables. Values only, nothing is printed.
check_config(){
  dc config --format json | python3 -I -c '
import json,sys
c=json.load(sys.stdin)["services"]
env=c["backend"].get("environment") or {}
want={"HEATING_CONTROL_P0":"true","HEATING_CONTROL_ENABLED":"false","HEATING_CONTROL_WRITE":"false",
      "HEATING_CONTROL_RELEASE":"disabled","HEATING_SOURCE":"loki"}
bad=[k for k,v in want.items() if str(env.get(k))!=v]
if (env.get("FAMILY_HEATING_CONTROL_TOKEN") or "")!="": bad.append("FAMILY_HEATING_CONTROL_TOKEN")
if bad: raise SystemExit("Heizungssteuerung nicht gesperrt: "+", ".join(bad))
for s in ("backend","frontend"):
  hc=(c[s].get("healthcheck") or {})
  if hc.get("disable"): raise SystemExit("Healthcheck deaktiviert: "+s)
print("Heizung gesperrt (P0, ENABLED=false, WRITE=false, RELEASE=disabled, kein v2-Token)")
' || die 'Konfiguration verletzt die Heizungssperre.'
  grep -q '\${FAMILY_BACKEND_IMAGE' "$compose_file" && grep -q '\${FAMILY_FRONTEND_IMAGE' "$compose_file" \
    || die "$compose_file nutzt noch keine FAMILY_*_IMAGE-Variablen (siehe compose.proposal.diff)"
}

running_check(){ # after up: running containers must be healthy, locked and on the expected images
  local fe=$1 be=$2
  for s in backend frontend; do
    id=$(dc ps -q "$s"); [[ -n $id ]] || return 1
    [[ $(docker inspect "$id" --format '{{.State.Health.Status}}') == healthy ]] || return 1
  done
  [[ $(docker inspect "$(dc ps -q backend)" --format '{{.Image}}') == "$(docker image inspect "$be" --format '{{.Id}}')" ]] || return 1
  [[ $(docker inspect "$(dc ps -q frontend)" --format '{{.Image}}') == "$(docker image inspect "$fe" --format '{{.Id}}')" ]] || return 1
  docker inspect "$(dc ps -q backend)" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -qx 'HEATING_CONTROL_WRITE=false' || return 1
  docker inspect "$(dc ps -q backend)" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -qx 'HEATING_CONTROL_ENABLED=false' || return 1
}

db_schema(){ dc exec -T postgres psql -X -U family -d family_organizer -tA -c 'SELECT max(version) FROM public.family_schema'; }
current_images(){ for s in frontend backend; do id=$(dc ps -q "$s"); [[ -n $id ]] && docker inspect "$id" --format "$s {{.Config.Image}} {{.Image}}"; done; true; }

set_env(){ # <key> <value>: replace or append in .env, atomically, keeping mode
  local tmp; tmp=$(mktemp .env.XXXXXX)
  grep -v "^$1=" .env > "$tmp" || true
  printf '%s=%s\n' "$1" "$2" >> "$tmp"
  chmod --reference=.env "$tmp"; mv "$tmp" .env
}

restore(){ # <backup-dir>
  local b=$1
  [[ -f $b/.env && -f $b/$compose_file ]] || die "Backup $b unvollständig"
  cp -p "$b/$compose_file" "$compose_file"; cp -p "$b/.env" .env
  log "Konfiguration aus $b wiederhergestellt, starte Stack"
  dc up -d --no-build --wait --wait-timeout 180 backend frontend
}

case ${1:-} in
check)
  check_config; current_images; log "DB-Schema $(db_schema)"; exit 0 ;;
rollback)
  [[ $# == 2 && -d $2 ]] || die 'Aufruf: deploy.sh rollback <backup-dir>'
  restore "$2"; check_config; log 'Rollback abgeschlossen. Datenbank unverändert (Dump im Backup).'; exit 0 ;;
deploy)
  [[ $# == 3 ]] || die 'Aufruf: deploy.sh deploy <frontend-digest-ref> <backend-digest-ref>' ;;
*) sed -n 2,8p "$0"; exit 2 ;;
esac
fe=$2; be=$3
[[ $fe =~ ^ghcr\.io/$OWNER/family-frontend@sha256:[0-9a-f]{64}$ ]] || die "Frontend-Referenz $fe ist kein GHCR-Digest"
[[ $be =~ ^ghcr\.io/$OWNER/family-backend@sha256:[0-9a-f]{64}$ ]] || die "Backend-Referenz $be ist kein GHCR-Digest"

check_config
docker pull -q "$fe" >/dev/null; docker pull -q "$be" >/dev/null
label(){ docker image inspect "$1" --format "{{index .Config.Labels \"$2\"}}"; }
rev=$(label "$be" org.opencontainers.image.revision)
[[ $rev =~ ^[0-9a-f]{40}$ && $(label "$fe" org.opencontainers.image.revision) == "$rev" ]] || die 'Frontend und Backend stammen nicht aus demselben Commit.'
[[ $(docker image inspect "$fe" --format '{{.Config.User}}') == 1001:1001 && $(docker image inspect "$be" --format '{{.Config.User}}') == 1000:1000 ]] || die 'Image läuft nicht ohne Root.'
schema=$(label "$be" de.skords.family.schema); current=$(db_schema)
[[ $schema == "$current" ]] || die "Backend erwartet Schema $schema, Datenbank hat $current. Migration nur manuell mit Freigabe (docs/ci-cd.md)."

ts=$(date -u +%Y%m%dT%H%M%SZ)
backup=$STACK/.deploy-backups/$ts-${rev:0:7}
mkdir -p "$backup"
cp -p "$compose_file" .env "$backup/"
current_images > "$backup/previous-images.txt"
dc exec -T postgres pg_dump -U family -d family_organizer -Fc > "$backup/family_organizer.dump"
dc exec -T postgres pg_restore -l < "$backup/family_organizer.dump" | grep -q 'TABLE DATA public users' || die 'Datenbanksicherung unvollständig.'
printf 'frontend %s\nbackend %s\nrevision %s\nschema %s\n' "$fe" "$be" "$rev" "$schema" > "$backup/target.txt"
log "Backup $backup ($(du -h "$backup/family_organizer.dump" | cut -f1) Dump)"

set_env FAMILY_FRONTEND_IMAGE "$fe"
set_env FAMILY_BACKEND_IMAGE "$be"
if ! check_config >/dev/null || ! dc up -d --no-build --wait --wait-timeout 180 backend frontend || ! running_check "$fe" "$be"; then
  log 'Neue Version nicht gesund oder nicht gesperrt. Automatisches Rollback.'
  restore "$backup"
  die "Deployment ${rev:0:7} zurückgerollt. Vorheriger Stand läuft wieder, Backup $backup."
fi
log "Deployment ${rev:0:7} aktiv. Heizung gesperrt. Rollback: deploy.sh rollback $backup"
