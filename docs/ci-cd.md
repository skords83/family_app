# Build, Veröffentlichung und automatisches Deployment (GitHub Actions → GHCR → Sleipnir)

Stand 2026-12-24: **Das automatische Deployment ist aktiv** (`FAMILY_AUTO_DEPLOY=true`). Jeder freigegebene
Merge nach `main` wird nach grüner CI automatisch auf Sleipnir bereitgestellt. Die Merge-Freigabe ist die
Deployment-Freigabe, eine zweite Bestätigung gibt es nicht. Abschalten: `gh variable delete FAMILY_AUTO_DEPLOY`
(Releases werden dann weiter veröffentlicht, aber nicht deployt).

## 1. Ablauf

```
Feature-Branch ─push/PR─▶ validate.yml   Frontend │ Backend+PG16 │ Images: build ▶ smoke ▶ Deploy-E2E ▶ browser ▶ trivy
        │                                (Pflicht-Checks des Branch-Schutzes)
        ▼  Merge durch den Nutzer = Freigabe
main ─push─▶ release.yml ─▶ validate.yml (dieselben Jobs, dieselben Images)
                         ─▶ publish: die getesteten Images ▶ GHCR  <sha40>, main-<sha7>, latest
                         ─▶ deploy.yml (nur wenn vars.FAMILY_AUTO_DEPLOY == 'true')
                               SSH (Forced Command, Benutzer family-deploy) ▶ sudo family-deploy deploy <fe@sha256> <be@sha256>
                               ▶ Prüfungen ▶ Backup inkl. pg_dump ▶ .env-Image-Zeilen ▶ up --wait ▶ Gesundheit/Funktion/Sperre
                               ▶ bei Fehler automatisches Rollback
Actions ▶ „Deploy“ ▶ Run workflow (version = main-<sha7>)  ─▶ dasselbe deploy.yml (erneutes Deployment / Rollback auf ein Release)
```

- **Versionierung**: Deployt werden ausschließlich die Digests (`ghcr.io/skords83/family-…@sha256:…`) der im selben Lauf veröffentlichten Images. `latest` wird nie deployt. `deploy.sh` prüft zusätzlich, dass das Label `org.opencontainers.image.revision` beider Images gleich ist.
- **Freigabe**: Der Merge in das geschützte `main` ist die Freigabe. Dafür gelten PR-Pflicht, drei Pflicht-Checks, `strict` und `enforce_admins`. Eine zweite Freigabe pro Deployment ist nicht vorgesehen. Das Environment `production` dient nur noch als Secret-Container und lässt nur geschützte Branches zu.
- **Reihenfolge**: `release.yml` läuft pro Ref seriell, `deploy.yml` hat die Concurrency-Gruppe `deploy-production`. Ein Deploy-Lauf, dessen Commit nicht mehr `main` ist, endet ohne Wirkung. Der neuere Merge deployt sich selbst, ein älterer Commit überholt nie einen neueren. Auf Sleipnir verhindert zusätzlich `flock` parallele Läufe, auch manuelle.

## 2. Architekturentscheidung: Deployment-Skript statt Dockhand-API

Geprüft wurde Dockhand laut Handbuch (dockhand.pro/manual) und im Quellcode von v1.0.62, der auf Sleipnir laufenden und derzeit neuesten Version:
- Webhooks gibt es **nur für Git-Stacks** (`/api/git/stacks/{id}/webhook`). Ein Git-Stack bräuchte die Image-Digests als Commit im Repository. Das kollidiert mit dem Branch-Schutz und erzeugt zweite Commits pro Release.
- Interne Stacks lassen sich per REST-API neu deployen (`PUT /api/stacks/{name}/env/raw`, `POST /api/stacks/{name}/deploy`, Bearer `dh_…`). API-Tokens haben in der freien Edition **keine Scopes**. Ein Token in GitHub wäre Vollzugriff auf alle Stacks und Container auf Sleipnir, einschließlich Node-RED, Heizung und Dockhand selbst. Außerdem müsste Dockhand aus dem Internet erreichbar sein. Health-, Sperr- und Schema-Prüfungen sowie das Rollback müsste man dennoch selbst bauen.
- Die Auto-Updates von Dockhand arbeiten mit Tags beziehungsweise Digests einzelner Container. Sie können kein paarweises Frontend/Backend-Update aus einem Commit, keine Schema-Prüfung und kein Rollback.

**Entscheidung**: Ausführendes Organ bleibt `deploy/sleipnir/deploy.sh` auf Sleipnir, erreichbar nur über einen SSH-Forced-Command mit minimalen Rechten. Die **einzige Quelle der Wahrheit** für die laufende Version sind die beiden Zeilen `FAMILY_FRONTEND_IMAGE` und `FAMILY_BACKEND_IMAGE` in der `.env` des Dockhand-Stacks. Dockhand liest dieselbe Datei:
- Laut Handbuch ist die Env-Datei auf der Platte „single source of truth for non-secret variables“. In v1.0.62 übergibt Dockhand sie beim Deployment interner Stacks per `--env-file` und schreibt sie nur beim Speichern im Editor (`PUT /api/stacks/{name}/env/raw`, Rohinhalt). Dockhand-Secrets liegen verschlüsselt in der Datenbank und kommen nur als Shell-Umgebung hinzu. Bei gleichem Wert ist das Ergebnis identisch.
- Ein Redeploy in Dockhand, auch „Pull images“ (`--pull always`), startet deshalb immer die zuletzt deployte Version. Der E2E-Test weist nach, dass dabei kein Container neu erstellt wird.
- Dockhand bleibt für Logs, Status, Neustart und Überwachung zuständig. Es gibt keinen zweiten Deploy-Mechanismus: Der Weg für Releases ist der Merge, und ein Wechsel auf ein früheres Release läuft über den Workflow „Deploy“.

## 3. Sicherheitsmodell

**SSH**: Benutzer `family-deploy` mit gesperrtem Passwort und ohne `docker`-Gruppe. `authorized_keys` (root-eigen, für den Benutzer nicht änderbar) lautet `restrict,command="/usr/local/sbin/family-deploy-ssh"`, also kein Shell-, PTY- oder Forwarding-Zugang. Der Forced Command erlaubt nur `version`, `check` und `deploy <frontend@sha256> <backend@sha256>` (strikte Zeichen- und Formatprüfung). Er ruft per `sudo -n` (sudoers: genau `/usr/local/sbin/family-deploy`, `env_reset`; ohne `!requiretty`, das `sudo-rs` unter Ubuntu nicht kennt) das root-eigene, installierte `deploy.sh` auf. `rollback` und `adopt` sind nur lokal als root möglich. Aus GitHub wird **kein Skript mehr per stdin ausgeführt**: Der Workflow vergleicht nur den sha256 des installierten Skripts mit dem geprüften Stand im Repository und bricht bei Abweichung ab. Host-Key-Prüfung erfolgt strikt gegen `SSH_KNOWN_HOSTS`. Ein Deployment als `root` verweigert der Workflow.

**Heizung**: Ein Software-Deployment kann die Heizkörpersteuerung nie freigeben oder sperren. Die Betriebsart entscheidet der Betreiber mit `family-heating` in `/etc/family/heating-mode` (Details: `docs/Heizung-Loki-Gateway.md`):
- `deploy.sh` ändert nur die zwei Image-Zeilen der `.env`. Es vergleicht vor dem Neustart einen Fingerabdruck der gesamten gerenderten Konfiguration ohne Images (Environment, Labels/Traefik, Netze, Volumes, Healthchecks). Weicht er ab, wird nichts neu gestartet.
- Vor jedem Schritt, auch vor `rollback` und `adopt`, muss die gerenderte Konfiguration exakt zur Betriebsart passen: `p0` (Datei fehlt oder `p0`: `P0=true`, `WRITE=false`, `RELEASE=disabled`), `locked` (`P0=false`, `WRITE=false`, `RELEASE=disabled`) oder `released` (`P0=false`, `WRITE=true`, `RELEASE=approved`, `HEATING_RELEASE_FILE` und Mount `/etc/family:/run/family:ro`). Immer `HEATING_SOURCE=loki`, gültiges v1-Token, `ENABLED=true` nur mit unabhängigem v2-Token. Widersprüche, eine fremd beschreibbare, verlinkte oder unbekannte Betreiberdatei führen zum Abbruch vor jeder Änderung. Außerhalb von `p0` nur Backends mit Label `de.skords.family.heating-contract` ≥ 2.
- Nach dem Start prüft das Skript die Werte der Betriebsart im laufenden Container, einen Direktzugriff vom Frontend-Container (`GET …/heating/sync` muss 403 liefern) und die Heizungs-Warteschlange: gesperrt unverändert, freigegeben alle Aufträge von vor dem Deployment vorhanden. Fehlt etwas davon, folgt das Rollback. Rollbacks setzen nur Image-Digests aus der Sicherung und übernehmen nie Heizungswerte oder Tokens.
- Das Image enthält keine `HEATING_*`-Defaults (CI-Smoke). Images, deren Schema-Label von der DB abweicht, werden verweigert. Migrationen laufen nie automatisch.

**Zugangsdaten**: `deploy.sh` gibt die gerenderte Konfiguration nie aus, sondern nur Schlüsselnamen. Nicht gesetzte Compose-Variablen führen zum Abbruch. Das betrifft Dockhand-Secrets, die nur Dockhand injiziert und die außerhalb von Dockhand leer gerendert würden. Der Workflow nutzt kein `set -x`, legt den Schlüssel nur temporär an und löscht ihn per `trap`. GitHub maskiert die Secrets.

## 4. Tests

| Ebene | Datei | Inhalt |
|---|---|---|
| Guard (Fake-Docker, echte Compose-Interpolation in CI) | `scripts/ci/test-deploy-guard.sh` | 65 Fälle: Produktions-/Gateway-aus-Modus, ungültige Tokens, Schreibfreigaben, nicht gesetzte Variablen, Tag statt Digest, Commit-/Schema-Gleichheit, Pull-Fehler, Erfolg, Idempotenz, Rollback bei up-Fehler/unhealthy/fehlgeschlagener Funktionsprüfung/veränderter Warteschlange, Sperre gegen Parallelläufe, Backup-Aufbewahrung, `rollback` nur aus `.deploy-backups`, `adopt` (Probelauf, Anwendung, fremdes Image, entsperrte Heizung), Forced Command (erlaubte und 11 verweigerte Befehle) |
| E2E (echtes Docker, lokale Registry) | `scripts/ci/test-deploy-e2e.sh` | Produktionsnaher Stack aus der RC4a-Compose (Tag-Compose wie heute in Dockhand, P0-Modus mit v2-Token, migrierte PG16-DB mit Markerzeile). Geprüft: `adopt` ohne Neustart, Deployment, gleiche Version erneut, Dockhand-Redeploy mit Pull, Pull-Fehler, abstürzendes und dauerhaft ungesundes Release mit automatischem Rollback, zwei gleichzeitige Releases, manuelles Rollback. Nach jedem Schritt: Images, Health, Heizungsflags und Tokens im Container, Postgres-Container nicht neu erstellt, Markerzeile vorhanden, Warteschlange leer, `.env` außerhalb der Image-Zeilen bytegleich, Direktzugriff 403 |
| Backend-Smoke | `scripts/ci/smoke-backend.sh` | Heizungssperre und Node-RED-Sync im Produktionsmodus (unverändert) |

Beide Deploy-Tests laufen in jedem PR (Pflicht-Checks „Backend“ und „Images“).

## 5. Rollback

- **Automatisch**: Wird der neue Stand nicht innerhalb von 180 s gesund, läuft er nicht mit den Ziel-Images, fehlt die Sperre oder schlägt die Funktionsprüfung fehl, stellt `deploy.sh` Compose und `.env` aus dem gerade angelegten Backup wieder her und startet den vorherigen Stand. Der Workflow endet rot, der Nutzer bekommt die übliche GitHub-Benachrichtigung.
- **Auf ein früheres Release**: GitHub → Actions → „Deploy“ → „Run workflow“ (Branch `main`) mit `version = main-<sha7>`. Die Tags stehen in den Release-Läufen und in GHCR.
- **Exakter früherer Zustand (lokal, root auf Sleipnir)**: `family-deploy rollback <stack>/.deploy-backups/<ordner>`. Jeder Ordner enthält Compose, `.env`, die vorherigen Images, `pg_dump -Fc` und das Ziel. Die neuesten 10 bleiben, `*-adopt` bleibt immer.
- **Vor die Umstellung zurück**: `family-deploy rollback <stack>/.deploy-backups/<ts>-adopt` stellt die Tag-Compose von Dockhand wieder her.
- **Automatik abschalten**: Variable `FAMILY_AUTO_DEPLOY` löschen. Releases werden dann weiter veröffentlicht, aber nicht deployt.
- **Datenbank**: Wird nie automatisch zurückgespielt. Nur nach Rücksprache: Stack stoppen, `pg_restore` aus dem Dump des Backups.

## 6. Produktive Aktivierung (einmalig, nach Freigabe durch den Nutzer)

Voraussetzungen auf Sleipnir prüfen (nur lesend):
1. Dockhand-Version: geprüft mit v1.0.62 (Quellcode). Vor Dockhand-Updates das Changelog auf Änderungen an der `.env`-Behandlung prüfen.
2. Der Stack `family` verwendet die Env-Datei `.env` im Stackordner und **keine Dockhand-Secrets**. Secrets würden bei `deploy.sh` leer gerendert. Das Skript bricht dann zwar sicher ab, aber kein Deployment wäre möglich. Gegebenenfalls die Werte mit `deploy/sleipnir/migrate-dockhand-secrets.py` in die `.env` übernehmen. Das Skript nimmt die Werte aus dem laufenden Backend und setzt die `.env` auf Modus 600. Es prüft, dass `docker compose config` ohne Dockhand-Umgebung exakt die laufende Konfiguration ergibt, und entfernt danach die Secret-Einträge aus der Dockhand-DB. Ohne Argument läuft nur eine Prüfung, `--apply` führt die Migration aus, `--rollback <sicherung>` stellt den alten Stand her. Gleichnamige Werte in `.env` und Dockhand-Secret wären nicht stabil: Dockhand gibt Secrets als Shell-Umgebung mit, die bei Compose Vorrang vor der `.env` hat. Beim Speichern im Editor entfernt Dockhand außerdem alle als Secret markierten Schlüssel aus der `.env` (`mergeVariablesIntoRawContent`). Auf Sleipnir betraf das am 2026-12-24 `FAMILY_APP_PASSWORD_URI`, `FAMILY_HEATING_CONTROL_TOKEN` und `FAMILY_TELEMETRY_TOKEN`, dazu `APPLIANCE_WEBHOOK_SECRET` (bisher ungesetzt, also leer). Folge: Diese Werte sind in Dockhand danach im Klartext sichtbar (Editor, Container-Ansicht) und werden dort nicht mehr maskiert. Sie dürfen in Dockhand nicht wieder als Secret markiert werden.
3. Der Compose-Projektname ist `family` (Container `family-backend-1` …).
4. SSH vom Internet zu Sleipnir: `SSH_HOST` und Port wie beim früheren Workflow. `PasswordAuthentication no` gilt für alle Benutzer.

Schritte:
1. **Merge** dieses Branches (PR). `FAMILY_AUTO_DEPLOY` bleibt ungesetzt, es passiert noch nichts auf Sleipnir.
2. **Schlüssel**: lokal `ssh-keygen -t ed25519 -N '' -C github-actions-family-deploy -f family-gh-deploy`.
3. **Sleipnir (root)**, im aktuellen Checkout von `main`: `deploy/sleipnir/install-deploy-user.sh "$(cat family-gh-deploy.pub)"`. Die ausgegebenen Host-Key-Fingerprints notieren.
4. **Compose umstellen (root)**: `family-deploy check`, dann `family-deploy adopt` (Probelauf mit Diff), dann `family-deploy adopt --apply`. Das pinnt die gerade laufenden Images als Digests in die `.env` und ändert in der Compose nur `image:` und `pull_policy:` von Frontend und Backend. Es wird kein Container neu gestartet. Danach `family-deploy check`. In Dockhand den Stack öffnen und prüfen, dass Compose und `.env` die neuen Zeilen zeigen.
5. **GitHub** (Environment `production`):
   - `gh secret set SSH_PRIVATE_KEY --env production < family-gh-deploy`
   - `gh secret set SSH_HOST --env production`
   - `ssh-keyscan -t ed25519 <host> | gh secret set SSH_KNOWN_HOSTS --env production` (Fingerprint mit Schritt 3 vergleichen)
   - Danach den lokalen privaten Schlüssel löschen. Repository-Secrets `SSH_PRIVATE_KEY`, `SSH_HOST` (alter Root-Zugang) und `CR_PAT` (unbenutzt) löschen. Den alten Root-Key aus `/root/.ssh/authorized_keys` auf Sleipnir entfernen.
   - Den Required Reviewer am Environment `production` entfernen. Die Branch-Policy „protected branches“ bleibt.
6. **Probelauf**: Actions → „Deploy“ → Run workflow mit dem aktuell laufenden Release (`main-<sha7>`). Erwartet: „läuft bereits gesund und gesperrt. Nichts geändert.“ Damit sind SSH, sudo, Skriptversion und Prüfungen nachgewiesen, ohne Neustart.
7. **Aktivieren**: `gh variable set FAMILY_AUTO_DEPLOY --body true`. Ab dem nächsten Merge ist der Ablauf vollautomatisch.

Ändert sich `deploy/sleipnir/deploy.sh` oder `family-deploy-ssh` in einem PR, bricht das Deployment nach dem Merge mit einem klaren Hinweis ab. Auf Sleipnir dann `deploy/sleipnir/install-deploy-user.sh --update` ausführen und den Release-Lauf erneut starten. Das ist bewusst so: Neuer Deploy-Code wird nie unbemerkt aus GitHub ausgeführt.

## 7. Images und Pipeline-Details

- **`validate.yml`** (Push auf Nicht-`main`, PRs, `workflow_call`): Frontend aus `frontend/package-lock.json` (TypeScript, Vitest). Backend mit Root-Lockfile, `tsc`, Regressionstests, alle DB-Tests gegen PostgreSQL 16 ohne Skips, Durchlauf unter `TZ=UTC`, Deploy-Guard-Tests. Images: Build linux/amd64, Container-Smoke, Deploy-E2E, Browser-Smoke, Trivy, Export als Artefakt. Nur Leserechte, Actions per SHA gepinnt.
- **`release.yml`**: veröffentlicht die bytegleichen getesteten Images (Image-IDs geprüft). Tags sind unveränderlich, `latest` nur von `main`. Tag `v<version>` veröffentlicht `<version>` ohne Deployment.
- **Frontend**: statischer Export, Laufzeit `FROM scratch` mit Node, Benutzer `1001:1001`. **Backend**: scratch, `1000:1000`, Label `de.skords.family.schema`, das zu `src/db/migration.ts` passt.

## 8. Verbleibende Risiken

- **SSH aus dem Internet**: Die Runner von GitHub brauchen einen erreichbaren SSH-Port. Der Schlüssel kann nur deployen und nur Digests aus `ghcr.io/skords83/family-*`, die alle Prüfungen bestehen, aber eben auch ältere Releases oder `test-*`-Images aus `test-images.yml` (gleiche Pakete). Gegenmaßnahmen: Der Schlüssel liegt nur im Environment `production` und ist damit nur für Läufe auf `main` verfügbar. Optional lässt sich der Zugang auf ein Tailscale-Ephemeral-Netz beschränken (Tailscale-Action, ACL nur `sleipnir:22`).
- **Dockhand-Editor**: Wer in Dockhand eine veraltete `.env` offen hat und „Overwrite“ wählt, setzt die Image-Zeilen zurück. Das nächste Deployment korrigiert es, der laufende Stand bleibt bis zum Redeploy gleich.
- **Dockhand-Updates**: Ein künftiges Dockhand, das `.env` anders behandelt, würde zuerst im Abbruch von `deploy.sh` sichtbar (Fingerabdruck oder nicht gesetzte Variablen). Vor Dockhand-Updates das Changelog prüfen.
- **Schema-Änderungen** blockieren das automatische Deployment absichtlich. Die Migration bleibt ein manueller, freigabepflichtiger Schritt (Backup, Migrationsrolle, dann Deployment).
- **Google Fonts beim Build**, **Busybox-APKs vom Alpine-CDN**, **Node-Binary ohne Trivy-Erkennung** und das **Root-Lockfile mit React 18** bleiben wie bisher bekannt (Build bricht im Zweifel ab, siehe auch `project_react_18_19_split`).

## Produktive Einrichtung, Stand 2026-12-24

- `family-deploy` ist eingerichtet: Schlüssel `github-actions-family-deploy`, nur als Forced Command. Shell, Deploy ohne Digest und Portweiterleitung werden abgewiesen.
- Die Dockhand-Secrets sind in die `.env` übernommen (Modus 600), die Secret-Einträge in Dockhand entfernt. Sicherung: `/root/family-secrets-migration-20261224T104214Z`.
- `adopt --apply` wurde ohne Neustart der Container ausgeführt. Die Image-Zeilen der `.env` sind jetzt Digests.
- GitHub: Secrets `SSH_PRIVATE_KEY`, `SSH_HOST` und `SSH_KNOWN_HOSTS` liegen nur noch im Environment `production`. Dort gibt es keinen Pflicht-Reviewer mehr, aber die Regel „nur geschützte Branches“ gilt weiter.
- Entfernt: die Repository-Secrets `SSH_PRIVATE_KEY`, `SSH_HOST` und `CR_PAT` sowie der Root-Schlüssel `family-organizer-deploy`. Die Root-Schlüssel `github-actions-termina` und `termix-sleipnir` gehören zu anderen Diensten.
- Deploy-Läufe:
  - 51568630464: Probelauf mit `main-8b1e27c`, „Nichts geändert“
  - 51568733193: echtes Deployment von `main-9689882`
  - 51569256633: Wiederholung nach dem Entfernen der alten Zugänge, „Nichts geändert“
- Ein Dockhand-Render im Dockhand-Container ergibt dieselben Digests, ohne fehlende Variablen. Compose führt die Container weiterhin als Projekt `family`.
- `FAMILY_AUTO_DEPLOY=true` wurde am 2026-12-24 nach Freigabe gesetzt. Seitdem deployt jeder Merge nach `main` automatisch.
