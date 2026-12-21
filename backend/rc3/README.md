# RC3 – Prüfung vor dem Betrieb

Basis ist d7e3804 mit den lokalen RC1/RC2-Änderungen bis f8147b2. Kein automatischer Rollout. Der Kandidat ist für die Statusanzeige mit ausgeschalteter Steuerung vorgesehen. Im Produktionsmodus verweigert der Server den Start ohne HEATING_CONTROL_P0=true und HEATING_CONTROL_WRITE=false. Compose deaktiviert v2 zusätzlich und veröffentlicht keinen v2-Sonderrouter. Die v1-Telemetrie bleibt mit eigenem Token erreichbar.

## Isolierte Prüfung

Node 24.24, Backend und Shared gemäß Dockerfile kompilieren. Für den Testlauf @electric-sql/pglite 0.6.3 separat im NODE_PATH bereitstellen. Keine Produktionsvariablen oder .env verwenden.

    node backend/check-runtime.cjs
    TEST_PGLITE=1 node --test --test-concurrency=2 backend/test/*.test.cjs
    node backend/rc3/start-test.cjs
    bash backend/rc3/build-scan.sh --check

Der Starttest nutzt die kompilierte App, einen lokalen HTTP-Port und PGlite mit synthetischen Daten. Für den späteren expliziten AMD64-Bau verwendet build-scan.sh --build-scan ein Git-Archiv, einen temporären Docker-Buildx-Builder und Trivy. Der Export bekommt einen lokalen Namen mit Commit. Kein Registry-Push, kein Import, keine App-Container. Leere oder abweichende Subjects, fehlende SPDX/SLSA-Nachweise und hohe, kritische oder unbekannte Funde blockieren weiterhin. Die RC2-Basis enthält bekannte npm-Werkzeugbefunde. Vor einer Freigabe den tatsächlichen Scan prüfen und bei Bedarf eine aktualisierte geprüfte Basis pinnen. Kein automatisches Ignorieren. Ein lokaler Build ist kein signierter Herkunftsnachweis.

## Noch ausstehende Freigaben

1. Im isolierten PostgreSQL-16-Labor mit leerer DB und vorigem synthetischem Schema testen. Bei bestehendem Stand sind 26 App-Tabellen und drei zugehörige SERIAL-Sequenzen erwartet. Bootstrap bricht bei unbekannten Tabellen oder fremdem Besitzer ab. Die Rollen sind clusterweit und dürfen noch nicht existieren.
2. Vor einem späteren Umstieg aktuellen Dump und Wiederherstellung, bisherige Compose-Konfiguration, Image-Digests und Zugang zur Administration prüfen. Wartungsfenster ohne parallele App-Schreibzugriffe. Kein Volume löschen.
3. Einmalig bootstrap.sql als family in family_organizer mit psql -X -v ON_ERROR_STOP=1. Das Skript überträgt ausschließlich die genannten App-Tabellen im dedizierten Schema public. Datenbank, Erweiterung und Administrator bleiben bei family. Passwörter für family_migrate und family_app separat per psql \password vergeben. Zugangsdaten nur URL-kodiert und getrennt bereitstellen.
4. Migration als separaten Auftrag aus migrate.compose.yaml zusammen mit docker-compose.yml im selben Projekt ausführen. Profil maintenance, Dienst migrate, nur für diesen Vorgang FAMILY_MIGRATE_PASSWORD_URI bereitstellen. Er benötigt bereits laufendes PostgreSQL. Die Migration ist transaktional und wiederholbar. Bootstrap und Migration sind getrennte Transaktionen. Bei Fehler keine neue App starten. Ursache prüfen und Migration wiederholen oder im Wartungsfenster den getesteten Stand mit bisheriger Rolle und passendem Backup wiederherstellen.
5. Die normale Compose-Datei benötigt FAMILY_APP_PASSWORD_URI, das bisherige POSTGRES_PASSWORD nur am Datenbankdienst, APPROVED_BACKEND_SHA256 ohne Präfix und TRUSTED_PROXY_IP. Der Digest muss im angegebenen Registry-Pfad verfügbar sein. Der lokale OCI-Export allein genügt dafür nicht. Die Frontend-Version bleibt festgeschrieben. Die Migrationsdatei im Normalbetrieb weglassen.
6. Direkte Traefik-IP dauerhaft reservieren, Header-Bereinigung am EntryPoint und eindeutigen DNS-Alias im proxy-Netz prüfen. Authentifizierung, NFC, Dashboard und v1 über Traefik im Labor prüfen. Keine Wildcard für CORS. Direkte HTTP-Anfragen außerhalb von Traefik sind im Produktionsmodus bis auf den lokalen Healthcheck gesperrt.
7. Keine automatische Produktivfreigabe. Vor einer späteren v2-Statusprobe zusätzlich backend/p0-preflight.sql, unabhängige Tokens und separaten Router prüfen. Keine Aktorausgabe.
