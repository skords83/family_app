# Prüfbefehle für Sleipnir und Dockhand (nur lesend)

Alle Befehle lesen nur. Sie starten nichts neu, ändern keine Datei, schreiben nicht in die Datenbank und rufen kein Heizungs-Endpoint schreibend auf. Ausführung als Benutzer mit Docker-Recht auf Sleipnir. Ausgaben mit Geheimnissen (`.env`, `docker compose config`) **nicht** weitergeben. Die Befehle maskieren die Werte selbst.

```bash
STACK=/var/lib/docker/volumes/docker_dockhand_data/_data/stacks/Sleipnir/family
cd "$STACK"
dc(){ docker compose --project-name family "$@"; }
```

## 1. Tatsächliche Compose-Konfiguration

```bash
ls -la "$STACK"                                   # welche Compose-Datei, .env, Rechte, Eigentümer
sha256sum compose.y*ml docker-compose.y*ml 2>/dev/null
# Vergleich mit der Vorlage des Vorschlags (RC4a-Wechselpaket family-switch/family.yaml):
#   erwartet 3d2f8390c90e9f1856da5c8799e371926d8e568783c87d4a63c1b88e3321167c
grep -nE '^\s+(image|pull_policy|user|read_only):' compose.y*ml
dc config --quiet && echo 'Compose gültig'
dc config --images                                # tatsächlich verwendete Image-Referenzen
dc ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'
for s in frontend backend postgres; do docker inspect "$(dc ps -q $s)" --format "$s {{.Config.Image}} {{.Image}} {{.Config.User}}"; done
docker image ls --digests | grep -E 'family|heating-rc4a-lab|postgres'
```

## 2. `.env`-Verhalten von Dockhand

```bash
stat -c '%a %U:%G %y %n' .env compose.y*ml        # Zeitstempel vor und nach einem Dockhand-Speichern vergleichen
cut -d= -f1 .env | sort                           # nur Schlüssel, keine Werte
grep -cE '^FAMILY_(FRONTEND|BACKEND)_IMAGE=' .env # erwartet heute 0
docker inspect "$(dc ps -q backend)" --format '{{index .Config.Labels "com.docker.compose.project.config_files"}} | {{index .Config.Labels "com.docker.compose.project.environment_file"}}'
docker volume inspect docker_dockhand_data --format '{{.Mountpoint}}'
ls -la "$(dirname "$STACK")"                      # weitere Dockhand-Dateien je Stack (z. B. Metadaten, eigene env-Kopie?)
```

In der Dockhand-Oberfläche nachsehen (nur ansehen, nicht speichern):
- Hält Dockhand die Umgebungsvariablen in der eigenen Datenbank und schreibt beim Speichern bzw. Redeploy eine eigene `.env`? Dann würde es `FAMILY_*_IMAGE`-Werte von `deploy.sh` überschreiben.
- Löst Dockhand bei einem Redeploy `pull` aus („Pull images“) oder nutzt es nur `up`?
- Führt Dockhand Auto-Updates oder Webhooks für den Stack aus?

## 3. GHCR-Zugriff

```bash
docker manifest inspect ghcr.io/skords83/family-frontend:latest >/dev/null && echo 'GHCR frontend lesbar'
docker manifest inspect ghcr.io/skords83/family-backend:latest  >/dev/null && echo 'GHCR backend lesbar'
grep -o '"ghcr.io"' ~/.docker/config.json 2>/dev/null || echo 'kein gespeicherter GHCR-Login (bei öffentlichen Paketen nicht nötig)'
# Lädt nur das Manifest, keine Layer und kein Container-Start:
docker manifest inspect ghcr.io/skords83/family-backend@sha256:<digest-aus-release> | head -20
```

## 4. Schema-Version der Datenbank

```bash
dc exec -T postgres psql -X -U family -d family_organizer -tA -c 'SELECT max(version) FROM public.family_schema'     # erwartet 3
dc exec -T postgres psql -X -U family -d family_organizer -tA -c "SELECT rolname FROM pg_roles WHERE rolname LIKE 'family%' ORDER BY 1"
docker image inspect localhost/family-backend-rc4:3dfeb4cc2a39ea9388c1cb4ae6c3fb553bf09f80 --format '{{index .Config.Labels "org.opencontainers.image.revision"}}'
# Schema-Label eines neuen Images (nach docker pull, falls freigegeben):
# docker image inspect ghcr.io/skords83/family-backend@sha256:<digest> --format '{{index .Config.Labels "de.skords.family.schema"}}'
```

## 5. Serverseitige Sperre der Heizungs-Aktorausgabe

Produktiver Sollzustand (bewusst so eingerichtet): `HEATING_CONTROL_P0=true`, `HEATING_CONTROL_ENABLED=true`,
`HEATING_CONTROL_WRITE=false`, `HEATING_CONTROL_RELEASE=disabled`, `HEATING_SOURCE=loki`, gültiges, vom v1-Token
verschiedenes `FAMILY_HEATING_CONTROL_TOKEN`. Node-RED synchronisiert authentifiziert über
`/api/smarthome/v2/heating/sync`. Die Aktorausgabe sperren drei voneinander unabhängige Stellen:
`writing()` verlangt `P0=false` und `WRITE=true`, `enqueue` lehnt deshalb ab, und `synchronize` beantwortet
im P0-Modus mit `409 p0_history`, sobald `heating_commands` auch nur eine Zeile enthält.
Ein leeres v2-Token wäre falsch: Das Backend verweigert dann mit `ENABLED=true` den Start
(`Independent v2 token required`).

```bash
# Gerenderte Konfiguration (nur Heizungsschlüssel, Token maskiert, Format- und Gleichheitsprüfung):
dc config --format json | python3 -Ic 'import json,re,sys
e={k:("" if v is None else str(v)) for k,v in json.load(sys.stdin)["services"]["backend"]["environment"].items()}
ok=lambda k: bool(re.fullmatch(r"[-_a-zA-Z0-9]{43}", e.get(k,"")))
for k in sorted(e):
  if k.startswith("HEATING"): print(k, e[k])
for k in ("FAMILY_TELEMETRY_TOKEN","FAMILY_HEATING_CONTROL_TOKEN"): print(k, "<gesetzt, Format ok>" if ok(k) else "<FEHLT/FORMAT FALSCH>")
print("v2-Token != v1-Token:", e.get("FAMILY_HEATING_CONTROL_TOKEN") != e.get("FAMILY_TELEMETRY_TOKEN"))'
# Laufender Container (Token nur als gesetzt/leer):
docker inspect "$(dc ps -q backend)" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E '^(HEATING_|TZ=)'
docker inspect "$(dc ps -q backend)" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -cE '^FAMILY_HEATING_CONTROL_TOKEN=.{43}$'   # erwartet 1
# Warteschlange (lesend), erwartet 0:
dc exec -T postgres psql -X -U family -d family_organizer -tA -c 'SELECT count(*) FROM heating_commands'
# HTTP von außen ohne Token: erwartet 401 (Route aktiv, Authentifizierung greift vor dem Parsen).
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://family.skords.de/api/smarthome/v2/heating/sync
```
Der `curl` ist ein POST ohne Token und ohne Body. Die Route lehnt ihn ab, bevor sie ihn verarbeitet. 503 hieße, dass das laufende Backend das v2-Token nicht akzeptiert. Dann wäre die Node-RED-Kommunikation schon jetzt gestört.

### 5a. Start-Validierung des neuen Backend-Images mit exakt dieser Konfiguration (isoliert)

Lädt das Release-Image (`docker pull`, ändert keinen laufenden Container) und führt in einem Wegwerf-Container
ohne Netzwerk nur die Startprüfung `validateHeatingMode` aus. Dieselbe Funktion ruft `dist/index.js` vor dem Lauschen auf.
Die Werte kommen aus der gerenderten Compose-Konfiguration und liegen nur kurz in einer 0600-Datei unter `/dev/shm`.

```bash
BE=ghcr.io/skords83/family-backend@sha256:3e0982d069589c71db7055c463af686b67c5944e2bf4bf556fb1220d242bddaa
docker pull "$BE"
envf=$(umask 077; mktemp /dev/shm/family-heat.XXXXXX); trap 'rm -f "$envf"' EXIT
dc config --format json | python3 -Ic 'import json,sys
e=json.load(sys.stdin)["services"]["backend"]["environment"]
for k,v in e.items():
  if k.startswith("HEATING_") or k in ("FAMILY_TELEMETRY_TOKEN","FAMILY_HEATING_CONTROL_TOKEN","NODE_ENV"): print(f"{k}={v}")' > "$envf"
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --user 1000:1000 \
  --env-file "$envf" --entrypoint /usr/local/bin/node "$BE" -e '
const h=require("/app/backend/dist/lib/heatingPolicy.js");
h.validateHeatingMode(process.env);
console.log("Startprüfung OK", "p0="+h.p0(), "writing="+h.writing(), "validMode="+h.validMode());
if (h.writing() || !h.p0()) process.exit(2);'
rm -f "$envf"; trap - EXIT
# erwartet: Startprüfung OK p0=true writing=false validMode=true
```

## 6. Zeitzone (Vorbereitung `compose.tz.proposal.diff`)

```bash
docker exec "$(dc ps -q backend)" /usr/local/bin/node -e 'console.log(Intl.DateTimeFormat().resolvedOptions().timeZone, new Date().toString())'
# erwartet heute: UTC
```

## 7. Ressourcen und Sicherungsplatz

```bash
df -h "$STACK" /var/lib/docker
dc exec -T postgres psql -X -U family -d family_organizer -tA -c "SELECT pg_size_pretty(pg_database_size('family_organizer'))"
command -v flock python3                          # von deploy.sh benötigt
docker compose version
```
