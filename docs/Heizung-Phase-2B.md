# Heizungssteuerung und Ferien zu Hause · Phase 2B

Stand 19.12.2026 · Vertrag mit Loki, Revision 2. Die Implementierung ist für die isolierte Abnahme vorgesehen. Beide neuen Schalter sind standardmäßig aus. Phase 2A behält ihren eigenen Datenweg.

## Ablauf

1. Im Bereich Heizung lädt die App neben der v1-Telemetrie alle 15 Sekunden den geschützten Status über `GET /api/heating/control`. Die Antwort enthält weder Journal noch Ersteller. Der Steuerstand kann jünger oder älter als die Telemetrie sein. Beide Zeitangaben bleiben sichtbar.
2. Eltern oder das gekoppelte Wanddisplay öffnen die Vorschau. Jede Änderung braucht eine gültige Sitzung, eine persönliche Eltern-PIN, die Elternrolle, die Origin `https://family.skords.de`, JSON, einen sitzungsgebundenen CSRF-Nachweis und einen Idempotenzschlüssel. Eine allgemeine Admin-PIN genügt nicht. Bei identischer persönlicher und allgemeiner PIN greift die Sperre für die allgemeine PIN. Die Vorschau läuft nach zwei Minuten ab.
3. `POST /api/heating/commands` speichert genau einen Auftrag pro Gateway zur Zeit. HTTP 202 belegt die Annahme durch die App. Gleicher Schlüssel, gleiche Elternidentität und identische Nutzdaten liefern denselben Auftrag. Andere Daten ergeben 409. Zwischen neuen Aktionen liegen mindestens 60 Sekunden.
4. Loki sendet `POST /api/smarthome/v2/heating/sync` mit neun Geräten und Ergebnissen. Erst nach Commit liefert die App HTTP 200 mit schemaVersion 1, gatewayId loki und command als Objekt oder null. Kein aktiver Verbindungsaufbau zu Loki durch die App. Der technische Router ist auf Host, POST und den exakten Pfad beschränkt. PWA und HTTP-Header unterbinden das Caching.
5. Die App prüft beide Schreibschalter, die Revision und die Frische vor Annahme und Ausgabe. Versand und letzter neuer Empfang müssen jünger als 60 Sekunden sein. Nach einer längeren Pause dient der erste frische Bericht der Wiederaufnahme. Identische Pakete erneuern keine Frist. Die Auftragslaufzeit beträgt 120 Sekunden. Auslieferung nur mit mehr als 30 Sekunden Restlaufzeit und derselben UUID. Bei veränderten Vorwerten vor Erstausgabe ist eine neue Freigabe nötig.

## Bedienung und Grenzen

**Sollwert.** 18 bis 23 °C in Schritten von 0,5 °C bis zum nächsten Schaltpunkt. Beobachtung höchstens 90 Sekunden alt, nächster Wechsel in mehr als 120 Sekunden und höchstens 24 Stunden. Aktueller Sollwert, Zeitpunkt und Folgewert müssen der Vorschau entsprechen. Die lokale Gerätefreigabe und die Schutzbedingungen prüft Loki erneut. Eine reine Feriensperre verhindert keine manuelle Auswahl.

**Endzeit und Programm.** Optional `untilAt` (mindestens 10 Minuten, spätestens zwei Minuten vor dem Schaltpunkt): Loki stellt dann den vor der Änderung beobachteten Programmwert selbst wieder her und meldet die Übernahme über `ownedUntil`. `restoreProgram` setzt diesen Programmwert sofort, solange der Schaltpunkt derselbe ist (sonst `restore_unverified`). Beide werden wie `setTarget` über das Rücklesen bestätigt. Loki-Seite und Betrieb: `docs/Heizung-Loki-Gateway.md`.

**Bedienoberfläche (Dez 2026).** Plus und Minus in 0,5-°C-Schritten, Dauer als Auswahlfeld (1–4 Stunden oder „Bis Programmwechsel“, Standard 1 Stunde, nur Zeiträume mit Ende mindestens fünf Minuten vor dem Schaltpunkt). Vor der PIN wird der Auftrag eingefroren, die Zusammenfassung entsteht aus genau diesem Objekt. Hintergrundabfragen ändern weder Auswahl noch eingefrorenen Auftrag. Eine abgelaufene 120-s-Freigabe wird beim Bestätigen durch die aktuelle ersetzt, der Inhalt bleibt gleich. Weniger als zehn Minuten vor einem Programmwechsel bietet die App keine Änderung mehr an und hält einen bereits eingefrorenen Auftrag zurück (der Server erlaubt bis zwei Minuten). Rückmeldungen in Alltagssprache, interne Codes nur unter „Technische Details“.

**Doppelte Aufträge.** Gleicher Freigabeschlüssel liefert dieselbe Antwort ohne neue Zeile. Solange ein Auftrag queued, offered, pending oder ungeklärt ist, lehnt der Server jeden weiteren mit `busy` ab (zusätzlich eindeutiger Index `heating_one_open`). Nach confirmed passt der alte Ausgangswert nicht mehr (`state_conflict`), zwischen Aufträgen liegen mindestens 60 Sekunden (`wait`). Damit erzeugen eine verlorene Antwort, ein erneut geöffnetes Formular oder ein Neuladen keinen zweiten Auftrag.

**Ferien.** Anfang und letzter Tag einschließlich werden manuell gewählt, maximal 90 Berliner Kalendertage. Die Vorschau zeigt wegfallende Tage. Keine Kopplung an Schulferien. Loki entscheidet werktags ab 08:00 und strikt vor 08:15 anhand des beobachteten Übergangs über 21 °C bis 13:00 im Wohnbereich, 13:30 in den Kinderzimmern und 15:00 im Büro. Keine Nachholung, kein Schlafzimmer, keine Abendverlängerung, keine Änderungen der FRITZ!-Grundprogramme.

**Rückmeldung.** stored bestätigt nur die passende Planrevision mit passendem Zeitraum oder leerem Plan bei Storno. Ein Stornowunsch allein beendet den Plan nicht. pending stoppt die Zustellung. confirmed bezieht sich auf den Sollwert. already_set bezeichnet einen bereits passenden Wert. Eine erreichte Raumtemperatur lässt sich daraus nicht ableiten. Nur ein zukünftiges ownedUntil belegt die weiter gemeldete Ferienübernahme. Rücknahmen und Teilergebnisse sind je Gerät sichtbar.

**Störung.** Vor jeder Zustellung abgelaufene Aufträge verfallen. Bei möglicher Zustellung ohne Beleg oder einem mehr als 210 Sekunden alten pending bleibt der Auftrag ungeklärt und sperrt Folgeaufträge. Ein später gültiger Beleg kann ihn auflösen. Bei uncertain oder overridden die Lage vor einer erneuten bewussten Aktion prüfen. Keine automatische neue UUID. Unbekannte IDs, widersprüchliche Endergebnisse und Revisionskonflikte sperren den Schreibweg dauerhaft bis zur manuellen Klärung. Bei mehr als 24 Stunden Ausfall können terminale Belege auf Loki fehlen.

## Migration, Konfiguration und Rückweg

Die bestehende Schema-Initialisierung ergänzt idempotent heating_control mit dem letzten Gerätesnapshot als JSONB und heating_commands mit UUID, Eltern-ID, Anfrageschlüssel, unveränderlichen Auftragsdaten, Fristen, Status und Ergebnis. Ein Zeilenschloss und ein partieller eindeutiger Index schützen den aktiven Auftrag. Der Vergleich nutzt die vollständigen Nutzdaten ohne PIN. Es gibt keine Änderung an den v1-Tabellen. Aufträge bleiben für den Journalabgleich erhalten. Vor späterer Inbetriebnahme Datenbank und Loki-Journal sichern.

| Variable im Backend | Funktion |
|---|---|
| HEATING_SOURCE | loki ist Voraussetzung. Bestehende Quelle unverändert lassen. |
| FAMILY_TELEMETRY_TOKEN | Bestehendes v1-Geheimnis unverändert lassen. |
| FAMILY_HEATING_CONTROL_TOKEN | Separat auf beiden Seiten hinterlegen. 32 zufällige Bytes, 43 Base64url-Zeichen ohne Padding. |
| HEATING_CONTROL_ENABLED | Standard false. Bei späterer Abnahme zuerst nur Status prüfen. |
| HEATING_CONTROL_WRITE | Standard false. Freigabe separat nach Prüfung der Geräte und Gruppen. |
| HEATING_CONTROL_RELEASE | `approved` nur zusammen mit WRITE=true. |
| HEATING_RELEASE_FILE | Pfad der Betreiberdatei im Container (`/run/family/heating-mode`). Schreiben nur, solange sie `released` enthält. Wird alle 2 s gelesen. |

Sync-Limit je Backend-Prozess 10 pro Minute, 524288 Byte, höchstens 2048 Journalzeilen. Bei vollem Journal keine Ausgabe. Die Aktionssperre ist datenbankweit. Konfiguration für eine Familie und einen Loki pro Installation.

**Stopp und Rollback.** Für einen sofortigen Stopp lokal FAMILY_2B_WRITE sperren und Aktor deaktivieren. Ein lokal gespeicherter Ferienplan kann unabhängig vom VPS weiterlaufen. App-Schreiben abschalten, offene Belege lesend abgleichen, danach bei Bedarf Phase 2B deaktivieren und den Phase-2A-Stand wiederherstellen. Tabellen erhalten. Vor Wiederaufnahme Journal, Revision, Gerätefreigaben, offene UUIDs und etwaige Sperrgründe abgleichen. Keine pauschale Löschung oder automatische Neuinitialisierung.

## Isolierte Prüfung

Nach TypeScript-Build von shared und backend die Backendtests mit TEST_PGLITE=1 und TEST_HEATING_PG_URL für eine separate temporäre PostgreSQL-Instanz auf 127.0.0.1 ausführen. Der Test erzeugt und entfernt sein eigenes Schema. Ohne diese Variablen werden Datenbanktests übersprungen.

```sh
node_modules/.bin/tsc -p shared
node_modules/.bin/tsc -p backend
node_modules/.bin/tsc -p frontend
node --test --test-concurrency=2 backend/test/*.cjs
```

Der Browsercheck mit simulierten Antworten und die anonymisierte R2-Simulation sind separate Prüfungen außerhalb der Backend-Suite. Die Simulation enthält keine Freigabe für einen Echtbetrieb.

## Diagnoseprotokolle

Jeder Auftragsversuch erzeugt eine Zeile `[heating] command {…}` mit Zeitpunkt, Ergebnis (`accepted`/`rejected`), HTTP-Status, Grund (zum Beispiel `parent`, `approval_expired`, `busy`, `rate_limit`), Nutzerkennung und Auftragsinhalt. Nie enthalten: PIN, CSRF-Nachweis, Idempotenzschlüssel, Cookies oder andere Header. Angenommene Aufträge stehen zusätzlich mit Verlauf dauerhaft in `heating_commands`.

Mit dem Docker-Standardtreiber `json-file` gehen Containerprotokolle beim Neuerstellen verloren (so am 25.12. beim Sperren). Dauerhaft ohne neuen Dienst: Treiber `journald` für `backend`, eingetragen im Dockhand-Stack (`stacks/Sleipnir/family/compose.yaml`, Sicherung `.deploy-backups/20261225T205017Z-logging`) und im Referenz-Compose. Der Block greift erst, wenn der Backend-Container neu erstellt wird: beim nächsten Deployment oder bei `family-heating locked|released`. Dockhand rollt Dateiänderungen nicht selbst aus (internal stack, kein Auto-Update), `deploy.sh check` und `family-heating` werten die Datei unverändert aus.

```yaml
    logging:
      driver: journald
      options:
        tag: "{{.Name}}"
```

Speicher: Journal auf Sleipnir persistent (`/var/log/journal`), Standardgrenzen von journald (höchstens 10 % des Dateisystems, gedeckelt auf 4 GiB, keine Altersgrenze). Stand 25.12. etwa 3,9 GiB, Verlauf ab 28.08.2026. Das Backend schreibt nur wenige KiB pro Stunde, Einträge bleiben also mehrere Monate erhalten.

Einsehen: in Dockhand wie bisher (Docker liest journald-Protokolle über dieselbe Schnittstelle), auf der Kommandozeile mit `docker logs family-backend-1` (nur laufender Container) oder dauerhaft mit `journalctl CONTAINER_NAME=family-backend-1 --since today | grep '\[heating\]'` beziehungsweise `journalctl -t family-backend-1`.

## Inbetriebnahme · Aktortest A (25.12.2026)

Freigabe nur für `thermostat_buero`. Geplant waren 21,5 °C für 1 Stunde (Programm zu dem Zeitpunkt 21 °C, Wechsel um 23:00 Uhr auf 17,5 °C).

| Zeit (MEZ) | Ereignis |
|---|---|
| 19:52:02 | Ein Auftrag `95f64aa5…` angenommen: `setTarget` **23 °C, ohne Endzeit** (`untilAt` fehlt), Ausgangslage 21 °C / Revision 0 |
| 19:52:15 | An Loki übergeben |
| 19:52:52 | Vom Thermostat bestätigt (23 °C) |
| danach | Sperre auf beiden Systemen wieder gesetzt: Sleipnir `HEATING_CONTROL_WRITE=false`, `HEATING_CONTROL_RELEASE=disabled`; Loki `FAMILY_2B_WRITE=false`. Dabei Backend neu erstellt, die Containerprotokolle des Auftrags gingen verloren (json-file). |
| 23:00 | Regulärer Programmwechsel: Thermostat zurück auf 17,5 °C, gelesen 23:01:42, 23:05:42, 23:09:42 Uhr, erreichbar, kein weiterer Auftrag (`heating_commands` = 1) |

**Ergebnis: nicht bestanden.** Die Befehlskette (Annahme, Übergabe, Bestätigung, Rücklesung) und die Rückkehr zum Programm am Schaltpunkt funktionierten. Gesendet wurde aber nicht der bestätigte Wert. Im alten Formular nachgestellt (Browser, simulierte Antworten): Das Temperaturfeld war beim Öffnen fokussiert (Tastatureingabe „23“ setzt 23 °C), die Dauerauswahl zeigte nach jedem Minutenwechsel „bis zum Schaltpunkt“, während intern noch die alte Endzeit galt, und nach Ablauf der 120-s-Freigabe öffnete das Formular mit Vorgaben (21 °C, keine Endzeit). Welche dieser Wege genau zu 23 °C ohne Endzeit führte, ist mangels Protokollen nicht belegt. Behoben mit PR #15 (Oberfläche oben unter „Bedienoberfläche“, Auditzeilen und journald unter „Diagnoseprotokolle“).

**Noch nicht durchgeführt** (ausstehende Abnahme): A erneut (21,5 °C für 1 Stunde, Rückkehr zum Programm zur Endzeit), B „Zurück zum Programm“ vor Ablauf, C Notabschaltung in der App (Sleipnir sperren, offener Auftrag wird nicht mehr ausgeliefert), D Notabschaltung auf Loki (`FAMILY_2B_WRITE=false`), E Verhalten im Sperrmodus (Oberfläche zeigt keine Änderung an, Anfragen werden abgelehnt). Vorher eine erneute technische Vorprüfung nach dem Deployment von PR #15.

## Stand nach Deployment von PR #15 (26.12.2026, 00:20)

Release `27b8f2e` (Merge PR #15) automatisch ausgerollt um 00:10 Uhr. Der erste Release-Lauf scheiterte nur im Deploy-E2E-Test an einem 502 von Docker Hub beim Laden des Hilfsimages `registry:3`; ein erneuter Lauf derselben Jobs war vollständig grün. Laufend: `family-backend@sha256:cf7187c5…`, `family-frontend@sha256:5d01b0ea…`, Rückweg `deploy.sh rollback …/.deploy-backups/20261225T231001Z-27b8f2e` (mit Datenbanksicherung).

Technische Vorprüfung, nur lesend, ohne Heizkörperbefehl:

| Prüfpunkt | Ergebnis |
|---|---|
| Container | backend, frontend neu und healthy, postgres unverändert, `/api/health` 200 |
| Datenbestand | 29 Tabellen, Zeilenzahlen unverändert bis auf den nächtlichen Donetick-Lauf (00:01 Uhr, +27 `donetick_skips`, wie an den Vortagen) |
| Integrationen | CalDAV 7 Kalender ohne Fehler, Kontakte 37 Geburtstage, Abfallkalender 38 Termine, Heizungsdaten v1 laufend; keine Fehlerzeilen im Backend seit Start; Dashboard zeigt Termine, Essen, Aufgaben, Wetter |
| Steuer-Sync | Lücke nach Neustart wie erwartet (letzter 00:10:06, wieder ab 00:15:31), danach alle 20 s, keine Konflikte |
| journald | Backend mit Treiber `journald`, Tag `family-backend-1`; `docker logs` (Grundlage der Dockhand-Ansicht) und `journalctl CONTAINER_NAME=family-backend-1` liefern dieselben Zeilen; frontend und postgres bleiben `json-file` |
| Sperre Sleipnir | `HEATING_CONTROL_ENABLED=true`, `WRITE=false`, `RELEASE=disabled`, Betriebsart `locked` |
| Sperre Loki | Node-RED `FAMILY_2B_WRITE=false`, `FAMILY_2B_DEVICES=thermostat_buero`; Loki meldet `writeEnabled=false`, `active=false` |
| Gerätefreigabe | nur `thermostat_buero` ohne Sperrgrund, alle anderen acht `unverified` |
| Warteschlange | 1 Auftrag (Test A, bestätigt), 0 offen |
| Büro | erreichbar, Akku 40 %, kein Fehler, kein Fenster-/Boost-/Urlaubsmodus, Soll 17,5 °C, nächster Wechsel 08:00 Uhr auf 21 °C |
| Oberfläche produktiv | neue Fassung ausgeliefert (keine Begriffe Loki/Gateway/Rücklesung im Bundle); zeigt „Die Heizungssteuerung ist ausgeschaltet“, keine Schaltfläche „Temperatur ändern“, nur GET-Anfragen alle 15 s, keine Konsolenfehler |

Nicht im Betrieb nachweisbar, solange gesperrt: Die Auditzeile `[heating] command` entsteht erst nach der Anmeldung (ein anonymer Versuch endet vorher mit 401). Sie wird beim ersten Abnahmeschritt in `journalctl` geprüft.

### Zeitfenster für den Aktortest am 26.12.2026

Wochenendprogramm Büro laut InfluxDB (19. und 20.12. identisch, Feiertage seit 21.12. ebenfalls 23:00 Uhr): ab etwa 07:30 Uhr adaptives Aufheizen für 08:00 Uhr auf 21 °C, durchgehend bis 23:00 Uhr, dann 17,5 °C. Empfohlen: **Start zwischen 10:00 und 12:00 Uhr**, spätestens 20:30 Uhr (1 Stunde Auftrag plus mindestens 90 Minuten Abstand zum Wechsel um 23:00 Uhr). Vor dem Start bestätigen: Steuerkontakt zeigt nach 08:00 Uhr „Nächster Wechsel 23:00 · 17,5 °C“, kein Deployment in den 10 Minuten davor (Sync-Lücke etwa 5 Minuten).

### Ausstehende Abnahme

1. Freigabe auf beiden Systemen nur für `thermostat_buero` (Loki `FAMILY_2B_WRITE=true`, Sleipnir `family-heating released`), danach Vorprüfung wiederholen.
2. A: 21,5 °C für 1 Stunde. Zusammenfassung vor der PIN, gesendeter Auftrag in `heating_commands` (Wert und `untilAt`) und Auditzeile vergleichen, Fortschritt bis „Vom Thermostat bestätigt“, Anzeige „Soll 21,5 °C“, Rückkehr auf 21 °C zur Endzeit.
3. B: erneuter Auftrag, dann „Zurück zum Programm“ vor Ablauf.
4. C: Notabschaltung Sleipnir (`family-heating locked`) mit offenem Auftrag, der danach nicht mehr ausgeliefert wird.
5. D: Notabschaltung Loki (`FAMILY_2B_WRITE=false`).
6. E: Sperrmodus, also Oberfläche ohne Änderungsmöglichkeit und Anfragen abgelehnt (Auditzeile mit Grund).
7. Danach beide Systeme wieder sperren und den Zustand nach dem nächsten Programmwechsel lesend prüfen.
