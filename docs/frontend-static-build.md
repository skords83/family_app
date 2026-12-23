# Statisches Frontend: Build und Bereitstellung

Seit RC4a läuft das Frontend als statischer Next.js-Export, ausgeliefert von `frontend/server.cjs`.
Das ist ein kleiner Node-Server ohne Abhängigkeiten, der nur Dateien aus `frontend/out` ausliefert.
Er leitet alte Links `/user/ID` mit 302 auf `/user?id=ID` um und setzt `no-store` außer für `/_next/static/`.
Die API erreicht der Browser über Traefik direkt beim Backend. Das Frontend liefert kein `/api` aus.

Bis RC4a lag diese Architektur nur als nicht versionierter Patch vor. Seit `7eb3ddee` ist sie vollständig im Repo:

| Datei | Zweck |
|---|---|
| `frontend/next.config.mjs` | `output: 'export'`, `images.unoptimized`, Build-Info inline |
| `frontend/package.json`, `frontend/package-lock.json` | Next 16.5.3, React 19.3.1, exakt gesperrt; Build mit `npm ci --ignore-scripts` im Ordner `frontend/` |
| `frontend/server.cjs` | Laufzeitserver (`npm start` nach `npm run build`) |
| `frontend/tests/static-smoke.cjs` | Browser-Smoke gegen den Export mit synthetischer API |
| `frontend/tests/task-priority-layout.mjs` | Layout- und Screenshot-Test gegen den Export |
| `deploy/frontend-static/*.in` | Vorlagen für Dockerfile, `prepare.sh`, `kurztest.sh` und README im Paket |
| `deploy/frontend-static/releases/<version>.md` | Release-Hinweise und Rollback-Ziel |
| `scripts/build-frontend-static.sh` | Erzeugt das komplette Paket aus einem Commit |

## Paket bauen

```bash
scripts/build-frontend-static.sh rc5-ux-1 ~/Downloads/Familien-App-RC5-UX family.yaml localhost/family-frontend-static:rc4a-1
```

Das Skript bricht ab, wenn `frontend/`, `deploy/` oder `scripts/` uncommittete Änderungen haben.
`family.yaml` ist die aktuelle Dockhand-Compose. Sie wird nur gelesen, um `compose.diff` zu erzeugen.
Das Docker-Image entsteht auf Sleipnir mit `prepare.sh`, weil das Laufzeit-Basisimage
`localhost/heating-rc4a-lab:3dfeb4c-4897b775bdee` nur dort liegt.

## Tests vor dem Paket

```bash
cd frontend
npx vitest run && npx tsc --noEmit -p .
npm run build && BIND_ADDRESS=127.0.0.1 PORT=31637 npm start &
BASE_URL=http://127.0.0.1:31637 CHROMIUM_PATH=/usr/bin/chromium node tests/task-priority-layout.mjs
EXPECT_COMMIT=$(git rev-parse --short=7 HEAD) EXPECT_VERSION=dev CHROMIUM=/usr/bin/chromium node tests/static-smoke.cjs
```

Für den Smoke muss der Build mit `APP_VERSION=<version>` laufen, sonst stimmt `EXPECT_VERSION` nicht.

## GitHub-Workflow `docker-publish.yml`: nicht kompatibel

Stand `7eb3ddee`. Der Workflow startet nur manuell und nur auf `main`, deshalb wirkt sich das vor einem Merge nicht aus.

- `frontend/Dockerfile` erwartet `.next/standalone` und startet `node server.js`. Mit `output: 'export'`
  entstehen beide nicht mehr, der Frontend-Job würde also scheitern.
- `npm run build` nutzt jetzt `next build --webpack`. Das Basisimage `node:20-alpine` erfüllt die
  Mindestversion von Next 16 (Node ≥ 20.9), RC4a baute aber mit Node 24.
- Der Workflow übergibt nur `GIT_COMMIT`. `APP_VERSION` und `BUILD_DATE` fehlen, die Versionsanzeige
  zeigt dann die Paketversion und das Datum des Commits.
- Das Ziel ist `ghcr.io/…/family-frontend:<sha>`. Produktiv läuft aber das lokal gebaute
  `localhost/family-frontend-static:<version>` auf dem RC4a-Laufzeitimage. Die Images haben unterschiedliche Basis, Benutzer und Startbefehl.

Vorschlag vor einem Merge nach main: `frontend/Dockerfile` auf einen mehrstufigen Build umstellen.
Die Build-Stufe nutzt `node:24-alpine` mit `npm ci --ignore-scripts` und `npm run build`. Die Laufzeitstufe enthält nur
`server.cjs` und `out/`, läuft als UID 1001 mit `CMD ["node","server.cjs"]` und dem Healthcheck auf `/heating`.
Oder den Frontend-Job aus dem Workflow entfernen, solange Sleipnir lokal baut. Nicht umgesetzt, weil ohne Docker lokal nicht testbar.
