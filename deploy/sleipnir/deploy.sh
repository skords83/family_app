#!/bin/bash
# Family stack on Sleipnir: switch to immutable GHCR digests, with backup and automatic rollback.
# Installed on Sleipnir as /usr/local/sbin/family-deploy (install-deploy-user.sh). GitHub Actions
# reaches it only through the SSH forced command family-deploy-ssh (check, version, deploy).
#
#   deploy.sh check                         read-only: heating lock, images, schema, health
#   deploy.sh version                       sha256 of this script (CI compares it with the repo)
#   deploy.sh deploy <frontend@sha256:…> <backend@sha256:…>
#   deploy.sh rollback <backup-dir>         restore compose + .env of a backup, then up --wait
#   deploy.sh adopt [--apply]               one-time: tag-based compose -> FAMILY_*_IMAGE digests
#
# Single source of truth for the deployed version: FAMILY_FRONTEND_IMAGE and FAMILY_BACKEND_IMAGE
# in the stack's .env, read by Dockhand and by this script alike. The script
#   - never changes heating flags, tokens, Node-RED, Traefik, volumes or the database schema
#     (it only rewrites the two image lines in .env and verifies that nothing else renders
#     differently),
#   - refuses to run unless the rendered backend config keeps the heating actuator locked
#     (P0, WRITE=false, RELEASE=disabled; v2 sync token must stay valid if ENABLED=true),
#   - refuses unset compose variables (e.g. Dockhand secrets, which only Dockhand can inject),
#   - refuses images whose schema label differs from the database (no implicit migration),
#   - refuses frontend/backend images from different commits,
#   - backs up compose, .env, previous image digests and a pg_dump before switching,
#   - rolls back to the backup if the stack does not become healthy, locked and reachable,
#   - does nothing if the requested version already runs healthy (idempotent re-deploy).
# Nothing it prints contains secret values: the rendered config is only read by python.
set -euo pipefail
umask 077
STACK=${FAMILY_STACK_DIR:-/var/lib/docker/volumes/docker_dockhand_data/_data/stacks/Sleipnir/family}
REPO=${FAMILY_IMAGE_REPO:-ghcr.io/skords83}
WAIT=${FAMILY_WAIT_TIMEOUT:-180}
[[ $WAIT =~ ^[0-9]+$ ]] || { echo 'FAMILY_WAIT_TIMEOUT ungültig' >&2; exit 2; }
if [[ ${1:-} == version ]]; then sha256sum "$(readlink -f "$0")" | cut -d' ' -f1; exit 0; fi
cd "$STACK"
dc(){ docker compose --project-name family "$@"; }
log(){ printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }
die(){ log "STOP $*"; exit 1; }
exec </dev/null # no child may read from the SSH session
compose_file=$(ls compose.yaml compose.yml docker-compose.yaml docker-compose.yml 2>/dev/null | head -1 || true)
[[ -n $compose_file && -f .env ]] || die "Compose-Datei oder .env fehlt in $STACK"

exec 9>"$STACK/.deploy.lock"
flock -n 9 || die 'Ein anderes Deployment läuft.'

# Rendered config as JSON (stdout, never printed). Refuses unset variables: Dockhand secrets
# are only injected by Dockhand itself, outside it they would silently render as empty.
render(){ # [compose options, e.g. -f <file> --env-file <file>]: default is the live stack
  local err out unset
  err=$(mktemp)
  if ! out=$(dc "$@" config --format json 2>"$err"); then cat "$err" >&2; rm -f "$err"; return 1; fi
  unset=$(grep -oE '[A-Za-z_][A-Za-z0-9_]*\\?" variable is not set' "$err" | sed -E 's/\\?" variable is not set//' | sort -u | paste -sd, - || true)
  rm -f "$err"
  [[ -z $unset ]] || { log "Nicht gesetzte Compose-Variablen: $unset (Dockhand-Secret? siehe docs/ci-cd.md)" >&2; return 1; }
  printf '%s' "$out"
}

# Heating actuator lock. Accepted (mirrors backend/src/lib/heatingPolicy.ts, which refuses to
# start otherwise): P0=true, WRITE=false, RELEASE=disabled, SOURCE=loki and either
# ENABLED=false (gateway off) or ENABLED=true with an independent 43-char v2 token
# (production mode: Node-RED status sync authenticated, actuator output blocked by P0).
check_heating(){ # [compose options]
  local cfg
  cfg=$(render "$@") || die 'Konfiguration nicht auswertbar.'
  python3 -I -c '
import json,re,sys
c=json.load(sys.stdin)["services"]
env={k:("" if v is None else str(v)) for k,v in (c["backend"].get("environment") or {}).items()}
tok=lambda k: re.fullmatch(r"[-_a-zA-Z0-9]{43}", env.get(k,"")) is not None
want={"HEATING_CONTROL_P0":"true","HEATING_CONTROL_WRITE":"false",
      "HEATING_CONTROL_RELEASE":"disabled","HEATING_SOURCE":"loki"}
bad=[k for k,v in want.items() if env.get(k)!=v]
en=env.get("HEATING_CONTROL_ENABLED")
if en not in ("true","false"): bad.append("HEATING_CONTROL_ENABLED")
if not tok("FAMILY_TELEMETRY_TOKEN"): bad.append("FAMILY_TELEMETRY_TOKEN (Format)")
if en=="true":
  if not tok("FAMILY_HEATING_CONTROL_TOKEN"): bad.append("FAMILY_HEATING_CONTROL_TOKEN (Format)")
  elif env["FAMILY_HEATING_CONTROL_TOKEN"]==env.get("FAMILY_TELEMETRY_TOKEN"): bad.append("FAMILY_HEATING_CONTROL_TOKEN (= v1-Token)")
if bad: raise SystemExit("Heizungskonfiguration nicht im zulässigen Sperrmodus: "+", ".join(bad))
for s in ("backend","frontend"):
  hc=(c[s].get("healthcheck") or {})
  if hc.get("disable"): raise SystemExit("Healthcheck deaktiviert: "+s)
mode="Node-RED-Sync aktiv, v2-Token gesetzt" if en=="true" else "Gateway aus"
print(f"Heizung: Aktorausgabe gesperrt (P0=true, WRITE=false, RELEASE=disabled; ENABLED={en}, {mode})")
' <<<"$cfg" || die 'Konfiguration verletzt die Heizungssperre.'
}
# Hash of everything the stack renders except the two image references and their pull policy:
# environment, labels (Traefik), networks, volumes, healthchecks. Must not change on deploy.
fingerprint(){ # [compose options]
  local cfg
  cfg=$(render "$@") || return 1
  python3 -I -c '
import hashlib,json,sys
c=json.load(sys.stdin)
for s in ("backend","frontend"):
  c["services"][s].pop("image",None); c["services"][s].pop("pull_policy",None)
print(hashlib.sha256(json.dumps(c,sort_keys=True).encode()).hexdigest())
' <<<"$cfg"
}
check_images_vars(){
  grep -q '\${FAMILY_BACKEND_IMAGE' "$compose_file" && grep -q '\${FAMILY_FRONTEND_IMAGE' "$compose_file"
}
check_config(){
  check_heating
  check_images_vars || die "$compose_file nutzt noch keine FAMILY_*_IMAGE-Variablen (deploy.sh adopt)"
}

db(){ dc exec -T postgres psql -X -U family -d family_organizer -tA -c "$1"; }
db_schema(){ db 'SELECT max(version) FROM public.family_schema'; }
heating_queue(){ # number of queued actuator commands; -1 if the table does not exist yet
  if [[ $(db "SELECT to_regclass('public.heating_commands') IS NOT NULL") == t ]]; then
    db 'SELECT count(*) FROM public.heating_commands'
  else echo -1; fi
}
current_images(){ for s in frontend backend; do id=$(dc ps -q "$s"); [[ -n $id ]] && docker inspect "$id" --format "$s {{.Config.Image}} {{.Image}}"; done; true; }
envval(){ grep -m1 "^$1=" .env | cut -d= -f2- || true; }

# Functional probe: the frontend reaches the backend, and the backend refuses a direct
# (non-Traefik) peer on the heating API. GET only, never a command body.
probe_lock(){
  dc exec -T frontend /usr/local/bin/node -e "fetch('http://backend:3001/api/smarthome/v2/heating/sync',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.status===403?0:1),()=>process.exit(1))" >/dev/null 2>&1
}
running_check(){ # <fe> <be> [queue-before]: containers healthy, locked, reachable, on the expected images
  local fe=$1 be=$2 q=${3:-} id env
  for s in backend frontend; do
    id=$(dc ps -q "$s"); [[ -n $id ]] || { log "$s läuft nicht"; return 1; }
    [[ $(docker inspect "$id" --format '{{.State.Health.Status}}') == healthy ]] || { log "$s nicht healthy"; return 1; }
  done
  [[ $(docker inspect "$(dc ps -q backend)" --format '{{.Image}}') == "$(docker image inspect "$be" --format '{{.Id}}')" ]] || { log 'Backend läuft nicht mit dem Ziel-Image'; return 1; }
  [[ $(docker inspect "$(dc ps -q frontend)" --format '{{.Image}}') == "$(docker image inspect "$fe" --format '{{.Id}}')" ]] || { log 'Frontend läuft nicht mit dem Ziel-Image'; return 1; }
  env=$(docker inspect "$(dc ps -q backend)" --format '{{range .Config.Env}}{{println .}}{{end}}')
  for kv in HEATING_CONTROL_P0=true HEATING_CONTROL_WRITE=false HEATING_CONTROL_RELEASE=disabled HEATING_SOURCE=loki; do
    grep -qx "$kv" <<<"$env" || { log "Laufender Container ohne $kv"; return 1; }
  done
  probe_lock || { log 'Funktionsprüfung: Frontend→Backend oder Zugriffssperre fehlgeschlagen'; return 1; }
  if [[ -n $q && $(heating_queue) != "$q" ]]; then log 'Heizungs-Warteschlange hat sich verändert'; return 1; fi
}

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
  dc up -d --no-build --wait --wait-timeout "$WAIT" backend frontend
}

adopt(){ # [--apply]: pin the running images as digests and switch the compose to FAMILY_*_IMAGE
  local apply=${1:-} s id dg revs=()
  if check_images_vars; then log "$compose_file nutzt bereits FAMILY_*_IMAGE."; return 0; fi
  check_heating
  ncompose=$(mktemp "$compose_file.adopt.XXXXXX"); nenv=$(mktemp .env.adopt.XXXXXX)
  trap 'rm -f "${ncompose:-}" "${nenv:-}"' EXIT
  cp -p .env "$nenv"
  for s in frontend backend; do
    id=$(dc ps -q "$s"); [[ -n $id ]] || die "$s läuft nicht; adopt pinnt die laufenden Images."
    id=$(docker inspect "$id" --format '{{.Image}}')
    dg=$(docker image inspect "$id" --format '{{range .RepoDigests}}{{println .}}{{end}}' | grep -m1 -E "^$REPO/family-$s@sha256:[0-9a-f]{64}$" || true)
    [[ -n $dg ]] || die "Kein $REPO-Digest für das laufende $s-Image."
    revs+=("$(docker image inspect "$id" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')")
    grep -v "^FAMILY_${s^^}_IMAGE=" "$nenv" > "$nenv.t" || true; mv "$nenv.t" "$nenv"
    printf 'FAMILY_%s_IMAGE=%s\n' "${s^^}" "$dg" >> "$nenv"
  done
  [[ ${revs[0]} =~ ^[0-9a-f]{40}$ && ${revs[0]} == "${revs[1]}" ]] || die 'Laufende Images stammen nicht aus demselben Commit.'
  python3 -I - "$compose_file" "$REPO" > "$ncompose" <<'EOF'
import re,sys
src,repo=sys.argv[1:]
out=[];svc=None;top=None;done=set()
for ln in open(src).read().split("\n"):
  m=re.match(r"^([A-Za-z_][^:]*):",ln)
  if m: top=m.group(1); svc=None
  m=re.match(r"^  ([A-Za-z0-9_.-]+):\s*$",ln)
  if top=="services" and m: svc=m.group(1)
  if top=="services" and svc in ("backend","frontend"):
    m=re.match(r"^    image:\s*['\"]?([^'\"\s]+)['\"]?\s*$",ln)
    if m:
      if not m.group(1).startswith(f"{repo}/family-{svc}"): sys.exit(f"{svc}: unerwartetes Image {m.group(1)}")
      v=f"FAMILY_{svc.upper()}_IMAGE"; ln=f"    image: ${{{v}:?{v} fehlt in .env}}"; done.add(svc)
    elif re.match(r"^    pull_policy:\s*\S+\s*$",ln): ln="    pull_policy: missing"
  out.append(ln)
if done!={"backend","frontend"}: sys.exit("image-Zeilen von backend/frontend nicht gefunden")
sys.stdout.write("\n".join(out))
EOF
  chmod --reference="$compose_file" "$ncompose"; chmod --reference=.env "$nenv"
  check_heating --project-directory "$STACK" -f "$ncompose" --env-file "$nenv"
  [[ $(fingerprint) == "$(fingerprint --project-directory "$STACK" -f "$ncompose" --env-file "$nenv")" ]] \
    || die 'Umstellung würde mehr als Image-Referenz und pull_policy ändern.'
  diff -u "$compose_file" "$ncompose" || true
  grep -E '^FAMILY_(FRONTEND|BACKEND)_IMAGE=' "$nenv"
  if [[ $apply != --apply ]]; then log 'Probelauf: nichts geändert. Anwenden mit: deploy.sh adopt --apply'; return 0; fi
  local b; b=$STACK/.deploy-backups/$(date -u +%Y%m%dT%H%M%SZ)-adopt
  mkdir -p "$b"; cp -p "$compose_file" .env "$b/"
  mv "$ncompose" "$compose_file"; mv "$nenv" .env
  log "Umgestellt (Sicherung $b). Laufende Container unverändert; deploy.sh check zeigt den Stand."
}

case ${1:-} in
check) # read-only; reports a missing image-variable switch instead of stopping
  check_heating
  check_images_vars && log 'Compose nutzt FAMILY_*_IMAGE.' || log "HINWEIS $compose_file nutzt noch keine FAMILY_*_IMAGE-Variablen (vor dem ersten Deploy: deploy.sh adopt)"
  current_images; log "DB-Schema $(db_schema)"; exit 0 ;;
adopt)
  [[ $# -le 2 && ${2:---apply} == --apply ]] || die 'Aufruf: deploy.sh adopt [--apply]'
  adopt "${2:-}"; exit 0 ;;
rollback)
  [[ $# == 2 ]] || die 'Aufruf: deploy.sh rollback <backup-dir>'
  b=$(readlink -f -- "$2" || true)
  [[ -n $b && -d $b && $b == "$(readlink -f "$STACK")/.deploy-backups/"* ]] || die 'Rollback nur aus <stack>/.deploy-backups/.'
  [[ -f $b/.env && -f $b/$compose_file ]] || die "Backup $b unvollständig"
  # Check the backup itself before anything is copied or restarted.
  check_heating --project-directory "$STACK" -f "$b/$compose_file" --env-file "$b/.env"
  restore "$b"; check_heating; log 'Rollback abgeschlossen. Datenbank unverändert (Dump im Backup).'; exit 0 ;;
deploy)
  [[ $# == 3 ]] || die 'Aufruf: deploy.sh deploy <frontend-digest-ref> <backend-digest-ref>' ;;
*) sed -n 5,10p "$0"; exit 2 ;;
esac
fe=$2; be=$3
[[ $fe =~ ^"$REPO"/family-frontend@sha256:[0-9a-f]{64}$ ]] || die "Frontend-Referenz $fe ist kein Digest aus $REPO"
[[ $be =~ ^"$REPO"/family-backend@sha256:[0-9a-f]{64}$ ]] || die "Backend-Referenz $be ist kein Digest aus $REPO"

check_config
docker pull -q "$fe" >/dev/null 2>&1 || die "Image $fe nicht ladbar. Nichts geändert."
docker pull -q "$be" >/dev/null 2>&1 || die "Image $be nicht ladbar. Nichts geändert."
label(){ docker image inspect "$1" --format "{{index .Config.Labels \"$2\"}}"; }
rev=$(label "$be" org.opencontainers.image.revision)
[[ $rev =~ ^[0-9a-f]{40}$ && $(label "$fe" org.opencontainers.image.revision) == "$rev" ]] || die 'Frontend und Backend stammen nicht aus demselben Commit.'
[[ $(docker image inspect "$fe" --format '{{.Config.User}}') == 1001:1001 && $(docker image inspect "$be" --format '{{.Config.User}}') == 1000:1000 ]] || die 'Image läuft nicht ohne Root.'
schema=$(label "$be" de.skords.family.schema); current=$(db_schema)
[[ $schema == "$current" ]] || die "Backend erwartet Schema $schema, Datenbank hat $current. Migration nur manuell mit Freigabe (docs/ci-cd.md)."
queue=$(heating_queue)

if [[ $(envval FAMILY_FRONTEND_IMAGE) == "$fe" && $(envval FAMILY_BACKEND_IMAGE) == "$be" ]] && running_check "$fe" "$be" >/dev/null; then
  log "Version ${rev:0:7} läuft bereits gesund und gesperrt. Nichts geändert."; exit 0
fi

ts=$(date -u +%Y%m%dT%H%M%SZ)
backup=$STACK/.deploy-backups/$ts-${rev:0:7}
mkdir -p "$backup"
cp -p "$compose_file" .env "$backup/"
current_images > "$backup/previous-images.txt"
dc exec -T postgres pg_dump -U family -d family_organizer -Fc > "$backup/family_organizer.dump"
# Listing first, then grep: `pg_restore | grep -q` would fail under pipefail (SIGPIPE).
toc=$(dc exec -T postgres pg_restore -l < "$backup/family_organizer.dump") || die 'Datenbanksicherung nicht lesbar.'
grep -q 'TABLE DATA public users' <<<"$toc" || die 'Datenbanksicherung unvollständig.'
printf 'frontend %s\nbackend %s\nrevision %s\nschema %s\n' "$fe" "$be" "$rev" "$schema" > "$backup/target.txt"
log "Backup $backup ($(du -h "$backup/family_organizer.dump" | cut -f1) Dump)"

before=$(fingerprint)
set_env FAMILY_FRONTEND_IMAGE "$fe"
set_env FAMILY_BACKEND_IMAGE "$be"
if [[ $(fingerprint) != "$before" ]] || ! check_config >/dev/null; then
  cp -p "$backup/.env" .env; die 'Neue .env würde mehr als die Images ändern. Nichts neu gestartet.'
fi
if ! dc up -d --no-build --wait --wait-timeout "$WAIT" backend frontend || ! running_check "$fe" "$be" "$queue"; then
  log 'Neue Version nicht gesund, nicht gesperrt oder nicht erreichbar. Automatisches Rollback.'
  restore "$backup" || die "Rollback fehlgeschlagen. Manuell: deploy.sh rollback $backup"
  die "Deployment ${rev:0:7} zurückgerollt. Vorheriger Stand läuft wieder, Backup $backup."
fi
log "Deployment ${rev:0:7} aktiv. Heizung gesperrt. Rollback: deploy.sh rollback $backup"
# Keep the newest FAMILY_KEEP_BACKUPS deployment backups (default 10); adopt backups stay.
keep=${FAMILY_KEEP_BACKUPS:-10}
[[ $keep =~ ^[1-9][0-9]*$ ]] || keep=10
ls -1d "$STACK"/.deploy-backups/*T*Z-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f] 2>/dev/null | sort | head -n -"$keep" | while read -r old; do
  rm -rf -- "$old"; log "Altes Backup entfernt: ${old##*/}"
done
