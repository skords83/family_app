# Build, Veröffentlichung und Deployment (GitHub Actions → GHCR → Sleipnir)

Stand 2026-12-23, Branch `feature/ux-task-prioritization`. Noch nicht auf `main` und noch nicht produktiv.

## 1. Bestandsaufnahme: wie bisher deployt wurde

| Ort | Trigger | Tags | Deployment |
|---|---|---|---|
| `main` (`926a67b1`), `.github/workflows/docker-publish.yml` | **automatisch bei jedem Push nach `main`** | nur `latest` | **ja**: `appleboy/ssh-action` als `root` auf Sleipnir, `docker compose pull && up -d --wait` im Dockhand-Stackordner `/var/lib/docker/volumes/docker_dockhand_data/_data/stacks/Sleipnir/family` |
| Feature-Branches seit RC3 (`84520857`) | **nur manuell** (`workflow_dispatch`) und nur mit `ref == main` | `<sha40>` | nein (SSH-Schritt entfernt) |

Beide früheren Aussagen stimmten also, nur für verschiedene Branches. Die Actions-Historie zeigt ausschließlich `push`-Läufe auf `main` (193 erfolgreich, 7 fehlgeschlagen, zuletzt 2026-12-18 für `926a67b1`, inklusive „Redeploy on server“). Die dispatch-only-Variante lief nie, denn sie existiert nicht auf `main`.

Seit RC4 nutzt die produktive Compose auf Sleipnir lokale Images mit `pull_policy: never` (`localhost/family-backend-rc4:3dfeb4cc…`, `localhost/family-frontend-static:rc4a-1`). Der Redeploy-Schritt auf `main` zog deshalb seither nichts Neues. Er läuft aber weiterhin mit Root-SSH bei jedem Push nach `main`. **Bis zum Merge dieses Branches gilt: kein Push nach `main`.** Sonst läuft der alte Workflow.

Probleme des alten Ablaufs, die hier behoben werden:
- `frontend/Dockerfile` baute noch den Next.js-Standalone-Server (`node:20-alpine`, `npm install` ohne Lockfile), obwohl die App seit RC4a als statischer Export läuft.
- Das statische Frontend-Image entstand nur auf Sleipnir aus dem lokalen Laborimage `localhost/heating-rc4a-lab:3dfeb4c-…` (`deploy/frontend-static/Dockerfile.in`). Diese Voraussetzung war nirgends reproduzierbar.
- Es gab keine Tests in CI, keine Smoke-Tests, keinen Scan, `latest` wurde ungeprüft überschrieben, und es gab kein Rollback.
- 19 DB-Tests liefen nie, weil sie `@electric-sql/pglite` brauchen und das nicht im Lockfile steht.

## 2. Neue Workflow-Architektur

```
Feature-Branch ─push─▶ validate.yml ──▶ (optional, manuell) test-Images in GHCR
                         frontend │ backend+PostgreSQL ─▶ images: build ▶ smoke ▶ browser ▶ trivy ▶ Artefakt
main ─push/merge─▶ release.yml ──▶ validate.yml (dieselben Jobs)
                                  ──▶ publish: exakt die getesteten Images ▶ GHCR (<sha40>, main-<sha7>, latest)
                                  ──▶ deploy: nur wenn vars.FAMILY_AUTO_DEPLOY=='true' UND Environment „production“ freigibt
Tag v<version> ─▶ release.yml ──▶ validate ▶ publish <version> (kein latest, kein Deploy)
```

**`.github/workflows/validate.yml`** (Push auf alle Branches außer `main`, PRs nach `main`, manuell, `workflow_call`):
- `frontend`: Installation isoliert aus `frontend/package-lock.json`, denn `frontend/` ist auch ein Workspace des Root-Pakets, dessen Lockfile noch React 18 pinnt. Danach TypeScript und Vitest im Checkout.
- `backend`: Root-Lockfile, `tsc` für shared und backend, Regressionstests (Europe/Berlin), **alle DB-Tests gegen einen PostgreSQL-16-Service-Container** (`TEST_PGLITE=1 TEST_PG_URL=…`, `backend/test/database.cjs`: eine eigene Datenbank pro Testinstanz, null Skips sind Pflicht), dazu der Heizungs-Warteschlangentest über `TEST_HEATING_PG_URL` und ein nicht blockierender UTC-Durchlauf (siehe offene Punkte).
- `images`: Build beider Images (linux/amd64), Container-Smoke (`scripts/ci/smoke-frontend.sh`, `scripts/ci/smoke-backend.sh`), Browser-Smoke gegen den laufenden Container (Playwright, synthetische API), Trivy (`scripts/ci/scan-images.sh`). Danach Export der getesteten Images als Artefakt.
- Test-Images: eigener Workflow `test-images.yml` (nur manuell, nicht auf `main`), Tags `test-<sha12>-<run_id>`. `validate.yml` selbst hat nur Leserechte.
- Kein SSH, keine Secrets außer `GITHUB_TOKEN` (`packages: write` nur in den Publish-Jobs von `release.yml` und `test-images.yml`), alle Actions per Commit-SHA gepinnt, Checkout ohne gespeicherte Credentials.

**`.github/workflows/release.yml`** ersetzt `docker-publish.yml`:
- `publish` lädt das Artefakt aus dem Validierungslauf, prüft die Image-IDs und pusht. **Veröffentlicht werden die bytegleichen, getesteten Images**, kein zweiter Build.
- Tags sind unveränderlich: Existiert `<sha40>`, `main-<sha7>` oder `<version>` schon, bricht der Job ab. `latest` gibt es nur für `refs/heads/main`.
- `deploy` überträgt nur Digests (`ghcr.io/skords83/family-…@sha256:…`) an `deploy/sleipnir/deploy.sh`, mit `StrictHostKeyChecking=yes` gegen das neue Secret `SSH_KNOWN_HOSTS`.

**Images**
- Frontend (`frontend/Dockerfile`): Build auf `node:24.24.0-alpine3.25@sha256:315dfd26…` (öffentlich, per Digest gepinnt, identisch zum Backend), `npm ci --ignore-scripts`, statischer Export. Die Laufzeit ist `FROM scratch` und enthält nur `node`, musl, libstdc++, libgcc, libatomic, `server.cjs` und `out/`: keine Shell, kein npm, kein Next-Server. Benutzer `1001:1001`, Dateien gehören root (nicht beschreibbar), HEALTHCHECK identisch zur Compose. Die Build-Metadaten `APP_VERSION`, `GIT_COMMIT` und `BUILD_DATE` (= Commit-Zeit, `SOURCE_DATE_EPOCH`) werden geprüft und erscheinen im Elternbereich.
- Backend (`backend/Dockerfile`): unverändert gehärtet (scratch, `1000:1000`, npm-freie Installation per Integritätsprüfung). Neu sind nur OCI-Labels und `de.skords.family.schema=3`. CI prüft, dass das Label zu `src/db/migration.ts` passt.
- Das alte Paketverfahren (`scripts/build-frontend-static.sh`, `deploy/frontend-static/`) bleibt als Notweg erhalten. Es setzt weiterhin das lokale Laborimage auf Sleipnir voraus und ist für GitHub-Builds nicht mehr nötig.

## 3. Heizungsintegration: Schutz im Ablauf

Die Sperre ist serverseitig (`backend/src/lib/heatingPolicy.ts`, `validateHeatingMode` vor `listen`), nicht nur in der Oberfläche. CI weist mit dem echten Image nach:
- Das Image enthält **keine** `HEATING_*`-Defaults. Alles kommt aus der Compose.
- Der Start wird verweigert bei `WRITE=true` ohne Freigabe, `P0=false`+`WRITE=true` ohne `RELEASE=approved`, `ENABLED=true` ohne unabhängigen v2-Token, veralteter Freigabe bei gesperrter Steuerung und bei fehlenden Flags.
- Gesperrt (Produktionswerte): `POST /api/smarthome/v2/heating/sync` liefert vom Traefik-Peer 503, auch mit Bearer-Token. Direktzugriffe liefern 403, `heating_commands` bleibt leer. Nach einem Container-Neustart ist alles unverändert.
- Die DB-Tests decken persistente Warteschlange, Rückbestätigungen, Ferienmodus, Elternfreigaben und das Node-RED-HTTP-Protokoll gegen echte PostgreSQL ab, mit simulierter Schreibberechtigung nur im Test.
- Smoke-Netz `--internal` ohne Egress: Node-RED, Loki und Heizkörper sind nicht erreichbar.
- `deploy.sh` verweigert jedes Deployment, dessen gerenderte Compose die Aktorausgabe nicht sperrt: verlangt sind `P0=true, WRITE=false, RELEASE=disabled, HEATING_SOURCE=loki` und ein gültiges v1-Token. Zulässig sind `ENABLED=false` (Gateway aus) und der produktive Modus `ENABLED=true` mit gültigem, vom v1-Token verschiedenem v2-Token (Node-RED-Sync authentifiziert, keine Befehle). Das entspricht `validateHeatingMode` im Backend. Nach dem Wechsel prüft das Skript den laufenden Container. Heizungsflags und Token ändert es nie.
- Regressionstests: `scripts/ci/test-deploy-guard.sh` führt `deploy.sh` gegen Wegwerf-Stacks mit einem Fake-`docker` aus (Produktionsmodus, ungültige Tokens, Schreibfreigaben, Schema/Commit-Prüfung, Auto-Rollback, Rollback auf die RC4a-Compose). Die Interpolation übernimmt in der CI die echte Docker Compose. `scripts/ci/smoke-backend.sh` startet das Backend-Image zusätzlich im Produktionsmodus gegen ein isoliertes PostgreSQL, mit synthetischen Tokens. Geprüft werden: authentifizierter Node-RED-Sync mit 200 und `command: null`, leere Warteschlange, 409 `p0_history` bei absichtlich nicht leerer Warteschlange, auch nach einem Neustart.

## 4. Produktive Compose: Vorschlag (noch nicht angewendet)

Basis ist die RC4a-Compose aus `Familie-RC4a-Wechsel.zip` (`family-switch/family.yaml`, sha256 `3d2f8390…167c`) plus Frontend `rc4a-1`. Bitte vor der Anwendung gegen die tatsächliche Datei in Dockhand abgleichen. Differenz (`deploy/sleipnir/compose.proposal.diff`), nur vier Zeilen:

```diff
   backend:
-    image: localhost/family-backend-rc4:3dfeb4cc2a39ea9388c1cb4ae6c3fb553bf09f80
-    pull_policy: never
+    image: ${FAMILY_BACKEND_IMAGE:?FAMILY_BACKEND_IMAGE fehlt in .env}
+    pull_policy: missing
   frontend:
-    pull_policy: never
-    image: localhost/family-frontend-static:rc4a-1
+    pull_policy: missing
+    image: ${FAMILY_FRONTEND_IMAGE:?FAMILY_FRONTEND_IMAGE fehlt in .env}
```

`.env` erhält zwei Zeilen (`deploy/sleipnir/env.proposal`). In **Schritt A** zeigen sie auf die heutigen lokalen RC4a-Images: Die Compose-Umstellung ändert dann nichts am laufenden Stand. In **Schritt B** setzt `deploy.sh` GHCR-Digests.

Geprüft und unverändert: Volume `postgres_data` (extern nicht berührt, `postgres` wird nicht neu erstellt), Netzwerke `family_net` und `family_edge` (extern, Alias `family-rc4-auth` für ForwardAuth), alle Traefik-Labels inklusive v1/v2-Router mit Priorität 150, `TRUSTED_PROXY_IP` 10.253.240.2, Healthchecks (Backend `/api/health`, Frontend `/heating`), Startreihenfolge `postgres healthy → backend healthy → frontend`, Härtung (read-only, `cap_drop: ALL`, `no-new-privileges`, tmpfs).
`pull_policy: missing` ist sicher, weil Digest-Referenzen unveränderlich sind. Für lokale RC4a-Tags greift das vorhandene Image.

## 5. Rollback

Grundsätze: Digests statt Tags, Frontend und Backend nur paarweise aus demselben Commit (das Skript prüft das Label `revision`), Schema-Gleichheit Backend-Label ↔ `family_schema` vor jedem Wechsel, keine automatische DB-Wiederherstellung.

`deploy.sh deploy` legt vor jedem Wechsel `<stack>/.deploy-backups/<UTC>-<sha7>/` an (Modus 700). Darin liegen Compose, `.env`, die vorherigen Image-IDs, `pg_dump -Fc` (mit `pg_restore -l` geprüft) und das Ziel. Werden die Container nicht innerhalb von 180 s `healthy`, zeigen sie nicht die erwarteten Images oder ist die Heizungssperre im laufenden Container nicht nachweisbar, stellt das Skript Compose und `.env` automatisch wieder her und startet den vorherigen Stand.

Manuell:
1. Vorheriges Release: `deploy.sh deploy <frontend@sha256:alt> <backend@sha256:alt>`. Die Digests stehen im GitHub-Step-Summary des jeweiligen Release-Laufs und in `previous-images.txt`.
2. Exakter früherer Zustand: `deploy.sh rollback <stack>/.deploy-backups/<ordner>`.
3. **Zurück zu RC4a**: In `.env` `FAMILY_BACKEND_IMAGE=localhost/family-backend-rc4:3dfeb4cc…` und `FAMILY_FRONTEND_IMAGE=localhost/family-frontend-static:rc4a-1` setzen (Backup aus Schritt A) und `docker compose --project-name family up -d --wait backend frontend`. Die lokalen Images vorher nicht löschen. Notfalls die gesicherte `family.yaml` aus dem RC4a-Wechselpaket in Dockhand zurückspielen.
4. Datenbank: Nur wenn eine (manuelle) Migration lief und zurückgenommen werden muss: Stack stoppen und `pg_restore` aus dem Backup-Dump, nach Rücksprache. RC5-UX ändert das Schema nicht (Version 3, Backend seit RC4 `3dfeb4cc` unverändert), deshalb ist der Rollback nach RC4a schemagleich.
5. Heizung: Weder Rollback noch Deployment fassen Heizungsflags an. `deploy.sh check` prüft die Sperre nur lesend.

Migrationen laufen nie automatisch. Steigt `de.skords.family.schema`, verweigert `deploy.sh` den Wechsel. Dann zuerst DB-Backup, danach Migration mit der Migrationsrolle (`backend/rc4/migrate.compose.yaml`, Image-Referenz per Digest), danach das Deployment. Das alles nur mit ausdrücklicher Freigabe.

## 6. Erstmalige Bereitstellung (erst nach Freigabe)

1. GitHub-Einstellungen: Environment `production` mit Required Reviewer anlegen. Secret `SSH_KNOWN_HOSTS` (Host-Key von Sleipnir) setzen. `FAMILY_AUTO_DEPLOY` **nicht** setzen. Optional `DEPLOY_SSH_USER` (statt root einen Benutzer mit Docker-Recht). Branch-Schutz für `main` mit den Checks `Frontend`, `Backend` und `Images`.
2. PR `feature/ux-task-prioritization → main`, Review, Merge. Damit verschwindet `docker-publish.yml` (Root-SSH bei jedem Push). `release.yml` validiert und veröffentlicht `<sha40>`, `main-<sha7>` und `latest`, **ohne** Deployment.
3. Auf Sleipnir: Compose in Dockhand nach Abschnitt 4 umstellen (Schritt A, lokale RC4a-Images), Stack neu laden, `deploy.sh check`.
4. Manuelles erstes Deployment mit den Digests aus Schritt 2: `deploy.sh deploy ghcr.io/skords83/family-frontend@sha256:… ghcr.io/skords83/family-backend@sha256:…`. Danach prüfen: Elternbereich zeigt `main-<sha7>`, Kinderseiten, Heizung gesperrt (`deploy.sh check`).
5. Erst nach einer Beobachtungszeit `FAMILY_AUTO_DEPLOY=true` setzen. Ab dann gilt: Merge nach `main` → Tests → Veröffentlichung → Freigabe im Environment → Deployment.

## 7. Offene Punkte und Risiken

- **Kalender unter UTC**: `calendar-visibility.test.cjs` („A deleted Friday …“) schlägt unter `TZ=UTC` fehl (Wiederholungstermine um 1 h verschoben, abgesagte Stunde bleibt sichtbar). Der produktive Container setzt kein `TZ` und läuft deshalb in UTC. Der Befund ist vorher vorhanden (Code seit RC4 unverändert).
  **Geprüfter Fix:** `TZ: Europe/Berlin` für den Backend-Dienst (`deploy/sleipnir/compose.tz.proposal.diff`, eine Zeile). `scripts/ci/smoke-backend.sh` weist im echten `scratch`-Image nach, dass Node die Zeitzone ohne zoneinfo über das eingebaute ICU auflöst, dass der Kalendertest ohne `TZ` fehlschlägt und mit `TZ=Europe/Berlin` besteht.
  Nebenwirkungen, beabsichtigt: Der Cron `generateDailyTasks` (`'5 0 * * *'`, ohne timezone-Option) läuft dann wie kommentiert um 00:05 Berliner Zeit statt um 01:05/02:05. Kontakte und Müll laufen um 03:10 Berliner Zeit statt UTC. Das „heute“ in `widgets/weather.ts` (`getDate()`) stimmt dann auch zwischen 23 und 01 Uhr. Heizung, Punkte, Donetick und Schulkalender nutzen ein explizites `APP_TZ` und ändern sich nicht. Die Einführung ist getrennt vom Image-Wechsel freizugeben, damit beides einzeln zurückgenommen werden kann.
- **Google Fonts beim Build**: `next/font/google` (Inter) wird beim Build geladen. Bei Ausfall bricht der Build ab, Bytes können variieren. Gegenmaßnahme: Schrift vendoren (`next/font/local`).
- **Busybox-APKs im Backend-Build** kommen per `ADD --checksum` vom Alpine-CDN. Wenn Alpine r13 ersetzt, schlägt der Build fehl (sicher, aber blockierend). Dann Basisimage-Digest und APK-Versionen gemeinsam aktualisieren.
- **Root-Lockfile** enthält für den Frontend-Workspace veraltete Einträge (React 18.3.1). Es wird nur für das Backend benutzt. Bereinigen, sobald es passt.
- **Node-Binary** wird von Trivy nicht erkannt (scratch ohne Paketdatenbank). Node 24.24.0 muss gegen die Node-Security-Releases geprüft werden, Updates erfolgen über den gemeinsamen Basis-Digest.
- **Dockhand**: Ob Dockhand `.env` oder Compose bei eigenen Redeploys überschreibt, ist auf Sleipnir zu prüfen, bevor `deploy.sh` produktiv läuft.
- **GHCR-Zugriff von Sleipnir**: Paketsichtbarkeit bzw. `docker login ghcr.io` auf Sleipnir prüfen (früher wurde `family-frontend` per Digest gezogen).
