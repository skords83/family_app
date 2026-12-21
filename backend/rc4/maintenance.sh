#!/usr/bin/env bash
# For a future supervised maintenance window only. No stack start/stop, no password in argv.
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")"
case "${1:-}" in
  --bootstrap|--migrate|--rollback-access|--check) ;;
  *) echo 'Select --check, --bootstrap, --migrate or --rollback-access';exit 2;;
esac
[[ -z ${DOCKER_CONTEXT:-} && -z ${DOCKER_HOST:-} && $(docker context show) == default ]]
[[ $(docker context inspect default --format '{{.Endpoints.docker.Host}}') == unix:///var/run/docker.sock ]]
db=family-postgres-1
[[ $(docker inspect "$db" --format '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}') == family/postgres ]]
sql(){ docker exec -i "$db" psql -X -qAt -v ON_ERROR_STOP=1 -U family -d family_organizer "$@"; }
[[ $(sql -c "SELECT current_setting('server_version_num')::int/10000,current_database(),current_user,pg_is_in_recovery()") == '16|family_organizer|family|f' ]]
if [[ $1 == --check ]]; then
  sql -c "SELECT tableowner,count(*) FROM pg_tables WHERE schemaname='public' GROUP BY tableowner"
  echo 'Read-only inventory. No migration.'
  exit
fi
[[ ${CONFIRM_FAMILY_MAINTENANCE:-} == 'family_organizer' ]] || { echo 'No maintenance confirmation';exit 1; }
[[ -z $(docker ps -q --filter label=com.docker.compose.project=family --filter label=com.docker.compose.service=backend) ]] || { echo 'Stop backend first';exit 1; }
[[ $(sql -c "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()") == 0 ]]
case "$1" in
  --rollback-access)
    sql < rollback.sql
    echo 'App logins disabled. Review and restore prior stack separately. No data removed.'
    exit ;;
esac
: "${FAMILY_BACKUP:?absolute path to fresh .dump required}"
[[ "$FAMILY_BACKUP" =~ ^/root/backups/family/family_[0-9_-]+\.dump$ && -s $FAMILY_BACKUP ]]
age=$(( $(date +%s) - $(stat -c %Y "$FAMILY_BACKUP") ))
(( age >= 0 && age < 3600 ))
[[ $(sha256sum "$FAMILY_BACKUP" |cut -d' ' -f1) == "$(cut -d' ' -f1 < "$FAMILY_BACKUP.sha256")" ]]
docker exec -i "$db" pg_restore --file=/dev/null < "$FAMILY_BACKUP"
[[ ${RC4_TAG:-} =~ ^[0-9a-f]{40}$ && ${RC4_IMAGE_ID:-} =~ ^sha256:[0-9a-f]{64}$ ]]
ref="localhost/family-backend-rc4:$RC4_TAG"
[[ $(docker image inspect "$ref" --format '{{.Id}} {{index .Config.Labels "org.opencontainers.image.revision"}}') == "$RC4_IMAGE_ID $RC4_TAG" ]]
[[ $(docker network inspect family_edge --format '{{.Internal}}') == true ]]
docker network inspect family_edge --format '{{range $id,$c := .Containers}}{{$id}}{{println}}{{end}}' |
  python3 -c 'import json,sys,subprocess,os,ipaddress
ids=sys.stdin.read().split()
if len(ids)!=1:sys.exit("Expected only Traefik on family_edge")
x=json.loads(subprocess.check_output(["docker","inspect",ids[0]]))[0]
net=x["NetworkSettings"]["Networks"]["family_edge"]
ip=os.environ["FAMILY_EDGE_PROXY_IP"]
if not (ipaddress.ip_address(ip).version==4 and x["State"]["Running"] and x["Config"]["Image"].split("/")[-1].startswith("traefik:") and net["IPAddress"]==ip and (net.get("IPAMConfig") or {}).get("IPv4Address")==ip):sys.exit("Traefik peer not pinned")'
if [[ $1 == --bootstrap ]]; then
  [[ $(sql -c "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tableowner='family'") == 26 ]]
  sql < ../rc3/bootstrap.sql
  echo 'Bootstrap complete. Set both role passwords separately before migration.'
else
  [[ ${FAMILY_MIGRATE_PASSWORD_URI:-} =~ ^[a-fA-F0-9]{64}$ ]]
  export DATABASE_URL="postgresql://family_migrate:$FAMILY_MIGRATE_PASSWORD_URI@postgres:5432/family_organizer"
  [[ $(docker inspect "$db" --format '{{with index .NetworkSettings.Networks "family_family_net"}}{{.NetworkID}}{{end}}') == "$(docker network inspect family_family_net --format '{{.Id}}')" ]]
  docker run --rm --pull=never --network family_family_net --no-healthcheck --user 1000:1000 \
    --cap-drop ALL --security-opt=no-new-privileges:true --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=32m \
    --label traefik.enable=false -e DATABASE_URL "$RC4_IMAGE_ID" /usr/local/bin/node dist/db/migrate.js
  unset DATABASE_URL
  [[ $(sql -c "SELECT version FROM family_schema") == 3 ]]
  echo 'Migration complete. No application deployment.'
fi
