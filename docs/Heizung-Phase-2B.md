# Heizungssteuerung und Ferien zu Hause · Phase 2B

Stand 26.12.2026, 21:00 · Vertrag mit Loki, Revision 2. **Abgeschlossen und produktiv:** acht Thermostate freigegeben (alle außer Küche), siehe [Abschluss](#abschluss-26122026). Abnahme am Büro-Thermostat und Funktionstest an der Essecke durchgeführt (Ergebnisse unten). Beide Schreibschalter sind standardmäßig aus. Phase 2A behält ihren eigenen Datenweg.

## Ablauf

1. Im Bereich Heizung lädt die App neben der v1-Telemetrie alle 15 Sekunden den geschützten Status über `GET /api/heating/control`. Die Antwort enthält weder Journal noch Ersteller. Der Steuerstand kann jünger oder älter als die Telemetrie sein. Beide Zeitangaben bleiben sichtbar.
2. Ein angemeldetes Familienmitglied öffnet die Vorschau. Jede Änderung braucht eine gültige Sitzung, die Origin `https://family.skords.de`, JSON, einen sitzungsgebundenen CSRF-Nachweis und einen Idempotenzschlüssel. Die Vorschau läuft nach zwei Minuten ab. Welche Aktion welche Berechtigung braucht, steht unter „Berechtigungen“.
3. `POST /api/heating/commands` speichert genau einen Auftrag pro Gateway zur Zeit. HTTP 202 belegt die Annahme durch die App. Gleicher Schlüssel, gleiche Elternidentität und identische Nutzdaten liefern denselben Auftrag. Andere Daten ergeben 409. Zwischen neuen Aktionen liegen mindestens 60 Sekunden.
4. Loki sendet `POST /api/smarthome/v2/heating/sync` mit neun Geräten und Ergebnissen. Erst nach Commit liefert die App HTTP 200 mit schemaVersion 1, gatewayId loki und command als Objekt oder null. Kein aktiver Verbindungsaufbau zu Loki durch die App. Der technische Router ist auf Host, POST und den exakten Pfad beschränkt. PWA und HTTP-Header unterbinden das Caching.
5. Die App prüft beide Schreibschalter, die Revision und die Frische vor Annahme und Ausgabe. Versand und letzter neuer Empfang müssen jünger als 60 Sekunden sein. Nach einer längeren Pause dient der erste frische Bericht der Wiederaufnahme. Identische Pakete erneuern keine Frist. Die Auftragslaufzeit beträgt 120 Sekunden. Auslieferung nur mit mehr als 30 Sekunden Restlaufzeit und derselben UUID. Bei veränderten Vorwerten vor Erstausgabe ist eine neue Freigabe nötig.

## Bedienung und Grenzen

**Sollwert.** 18 bis 23 °C in Schritten von 0,5 °C bis zum nächsten Schaltpunkt. Beobachtung höchstens 90 Sekunden alt, nächster Wechsel in mehr als 120 Sekunden und höchstens 24 Stunden. Aktueller Sollwert, Zeitpunkt und Folgewert müssen der Vorschau entsprechen. Die lokale Gerätefreigabe und die Schutzbedingungen prüft Loki erneut. Eine reine Feriensperre verhindert keine manuelle Auswahl.

**Endzeit und Programm.** Optional `untilAt` (mindestens 10 Minuten, spätestens zwei Minuten vor dem Schaltpunkt): Loki stellt dann den vor der Änderung beobachteten Programmwert selbst wieder her und meldet die Übernahme über `ownedUntil`. `restoreProgram` setzt diesen Programmwert sofort, solange der Schaltpunkt derselbe ist (sonst `restore_unverified`). Beide werden wie `setTarget` über das Rücklesen bestätigt. Loki-Seite und Betrieb: `docs/Heizung-Loki-Gateway.md`.

**Gemeinsame Regeln.** Alle Grenzen stehen in genau einer Datei, `shared/constants/heatingRules.json`: 18–23 °C, Schritt 0,5 °C, Mindestdauer 10 min, Abstand zum Schaltpunkt 120 s, Schaltpunkt höchstens 24 h entfernt, Beobachtung höchstens 90 s alt, Freigabe und Auftragslaufzeit je 120 s, 60 s zwischen Aufträgen, Dauern 1–4 h, Oberflächen-Reserven 5 bzw. 10 min. Das Backend importiert sie über `@family/shared`, das Gateway bekommt sie beim Installieren als Konstante in den Funktionsknoten eingebettet (`flow.cjs`), das Frontend erhält sie zur Laufzeit in `GET /api/heating/control` (`rules`), weil das Frontend-Image ohne `shared/` gebaut wird. Fehlen sie (älteres Backend), bietet die App keine Änderung an. Tests in allen drei Teilen lesen dieselbe Datei. Ohne verlässlich bekannten nächsten Schaltpunkt gibt es keine manuelle Änderung, auch nicht mit fester Dauer; unbegrenzte Übernahmen gibt es nicht.

**Bedienoberfläche (Finalisierung 26.12.2026).** Raumkachel: Raumname, Ist-Temperatur groß, Soll daneben, darunter nur Warnungen (unerreichbar, veraltet, Batterie schwach, Fensterfunktion, Boost, Fehlercode), eine aktive Übernahme mit Endzeit („Eigene Einstellung bis 14:00 Uhr, danach Programm“), der Sperrgrund und die Knöpfe „Ändern“ und „Zurück zum Programm“. Akku, nächster Wechsel, letzte Aktion, Adaptiv und übrige Betriebsdaten liegen hinter einem Info-Symbol je Kachel. Direkt nach einem Gateway-Neustart (noch keine Beobachtung) steht „Wird gerade abgefragt …“ statt einer Störungsmeldung.

Dialog: Raumname als Überschrift, Temperatur groß mit Plus und Minus, Dauer als Knöpfe (1–4 Std. oder „bis“ Schaltpunkt, nur Zeiträume mit Ende mindestens fünf Minuten vor dem Schaltpunkt), dann „Weiter“ und „Bestätigen“. Der Auftrag wird beim „Weiter“ eingefroren, die Bestätigung zeigt genau dieses Objekt (Temperatur, „bis 14:10 Uhr“, was danach gilt). Danach eine einzige Statuszeile: „Wird eingestellt …“, „Eingestellt. Das Thermostat übernimmt den Wert in den nächsten Minuten.“, „War bereits so eingestellt.“ oder eine Fehlermeldung. Eine fehlende Antwort heißt „bitte nicht erneut senden“. Die technischen Schritte (angenommen, übergeben, an die FRITZ!Box gesendet, von der FRITZ!Box bestätigt) und Codes stehen hinter dem Info-Symbol. Nirgends wird eine Bestätigung durch das Thermostat behauptet, denn belegt ist nur der Sollwert in der FRITZ!Box. Hintergrundabfragen ändern weder Auswahl noch eingefrorenen Auftrag. Eine abgelaufene 120-s-Freigabe wird beim Bestätigen durch die aktuelle ersetzt, der Inhalt bleibt gleich. Weniger als zehn Minuten vor einem Programmwechsel bietet die App keine Änderung mehr an und hält einen eingefrorenen Auftrag zurück (der Server erlaubt bis zwei Minuten).

**Berechtigungen.** Durchgesetzt im Backend (`routes/heatingControl.ts`, `lib/heatingControl.ts` `needsParent`), die Oberfläche blendet nur zusätzlich aus.

| Aktion | Wer | PIN |
|---|---|---|
| Vorübergehende Änderung mit Endzeit, Änderung bis zum bekannten nächsten Schaltpunkt, „Zurück zum Programm“ | angemeldete Familienmitglieder (Rolle parent oder child) | keine; bewusste Bestätigung im Dialog. Eine mitgeschickte PIN wird ignoriert |
| Ferien zu Hause planen oder beenden | Eltern-Sitzung oder gekoppeltes Wanddisplay | persönliche Eltern-PIN (Fehlversuchsgrenze wie bisher); der Auftrag wird der Person mit der PIN zugeordnet |
| Dauerhafte Änderungen an Heizprogrammen | nicht in der App (FRITZ!Box) | – |
| Gerätefreigaben, Schreibsperren, Notabschaltung, technische Konfiguration | nur Administratoren auf Sleipnir und Loki (`family-heating`, Dockhand, Node-RED) | – |

Andere Rollen oder unbekannte Konten erhalten 403 `member`, eine Ferienaktion ohne Eltern-Sitzung 403 `not_interactive`, ein Kind mit Ferienauftrag 403 `parent`. Ist der Schreibweg gesperrt, lehnt der Server jeden Auftrag zuerst mit 403 `disabled` ab, noch vor allen anderen Prüfungen, mit Auditzeile und ohne Datenbankzeile.

**Doppelte Aufträge.** Gleicher Freigabeschlüssel liefert dieselbe Antwort ohne neue Zeile. Solange ein Auftrag queued, offered, pending oder ungeklärt ist, lehnt der Server jeden weiteren mit `busy` ab (zusätzlich eindeutiger Index `heating_one_open`). Nach confirmed passt der alte Ausgangswert nicht mehr (`state_conflict`), zwischen Aufträgen liegen mindestens 60 Sekunden (`wait`). Damit erzeugen eine verlorene Antwort, ein erneut geöffnetes Formular oder ein Neuladen keinen zweiten Auftrag.

**Ferien.** Anfang und letzter Tag einschließlich werden manuell gewählt, maximal 90 Berliner Kalendertage. Die Vorschau zeigt wegfallende Tage. Keine Kopplung an Schulferien. Loki entscheidet werktags ab 08:00 und strikt vor 08:15 anhand des beobachteten Übergangs über 21 °C bis 13:00 im Wohnbereich, 13:30 in den Kinderzimmern und 15:00 im Büro. Keine Nachholung, kein Schlafzimmer, keine Abendverlängerung, keine Änderungen der FRITZ!-Grundprogramme.

**Rückmeldung.** stored bestätigt nur die passende Planrevision mit passendem Zeitraum oder leerem Plan bei Storno. Ein Stornowunsch allein beendet den Plan nicht. pending stoppt die Zustellung. confirmed bezieht sich auf den Sollwert. already_set bezeichnet einen bereits passenden Wert. Eine erreichte Raumtemperatur lässt sich daraus nicht ableiten. Nur ein zukünftiges ownedUntil belegt die weiter gemeldete Ferienübernahme. Rücknahmen und Teilergebnisse sind je Gerät sichtbar.

**Systemereignisse.** Was das Gateway ohne neuen Benutzerauftrag tut, meldet es als Ereignis im Sync (`events`, höchstens 64, 26 h aufbewahrt) mit Bezug auf den ursprünglichen Auftrag (`commandId`): `restored` (Endzeit erreicht, Programmwert zurückgeschrieben und rückgelesen), `restore_uncertain` (Rückschreiben ohne passende Rücklesung), `restore_unverified` (Schaltpunkt hat sich geändert, nicht zurückgeschrieben), `program_took_over` (Übernahme durch Programmwechsel beendet), `overridden` (fremde Änderung erkannt, erst nach zwei abweichenden Beobachtungen). Das Backend schreibt jedes neue Ereignis genau einmal nach dem Commit ins zentrale Protokoll: `[heating] event {"id":…,"type":"restored","deviceId":…,"commandId":…,"source":"loki"}` (journald, siehe unten). Es entsteht kein Auftrag und keine Datenbankzeile.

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

## Abnahme 26.12.2026 · Büro-Thermostat

Gerät `thermostat_buero`, alle anderen gesperrt. Stand main `27b8f2e1`. Nachweisstufen je schreibendem Test: **S1** FRITZ!Box nimmt `sethkrtsoll` an (Node-RED-Log „sent“), **S2** eine nach dem Schreiben gestartete Abfrage zeigt den Sollwert (Gateway confirmed, Datenbank, Telemetrie), **S3** Anzeige am Thermostat selbst. Die AHA-Schnittstelle kennt keine Quittung des Thermostats; S2 belegt nur den Sollwert in der FRITZ!Box.

| Test | Ablauf | Ergebnis |
|---|---|---|
| A | 21,5 °C für 1 h (Auftrag `8ef07723`, 08:17:27). Vorschau = API = Datenbank = Auditzeile, S1 nach 13 s, S2 nach 30 s; Rückkehr zur Endzeit 09:16:00 mit S1 nach 1 s und S2 nach 57 s | bestanden (S1, S2) |
| B | 22,5 °C bis 10:33 (`500975ef`), dann „Zurück zum Programm“ (`08814960`, 09:57:42): S2 nach 15 s, Übernahme gelöscht. Indirekter Hinweis: Ist stieg danach von 21 auf 23 °C | bestanden (S1, S2) |
| C1 | Sleipnir gesperrt während aktiver Übernahme (`fb8091eb`): Sperre sofort wirksam, Loki stellt um 11:02 trotzdem pünktlich zurück, übrige Sollwerte unverändert | bestanden |
| C2 | Auftrag `11b8dd1e` angenommen, Sperre 0,2 s später: nie an Loki übergeben, nach 120 s `expired`, kein Schreibbefehl | bestanden |
| E | Absenden nach der Sperre: App zeigt „Die Heizungssteuerung ist ausgeschaltet“ und sendet gar nicht. Serverseitige Ablehnung live nicht ausgelöst, deshalb jetzt deterministisch getestet (unten) | bestanden (Client), Server durch Test |
| D1 | Loki-Schreibsperre `FAMILY_2B_WRITE=false` während Übernahme `d98b2890` (Ersatz für den NOTAUS-Knopf, Node-RED-Zugang fehlte): kein Schreibbefehl, Übernahme über zwei Neustarts erhalten, nach Wiederfreigabe kontrollierte Rückkehr (`1589465b`, S2 nach 23 s) | bestanden; NOTAUS-Knopf ungeprüft |
| D2 | Loki gesperrt, Sleipnir frei: App bietet keine Änderung an, kein Auftrag, kein Schreiben | bestanden (Client) |
| Ende | 12:53:55 beide Systeme gesperrt. 0 offene Aufträge (8 confirmed, 1 expired), Büro 21 °C ohne Übernahme | gesperrt |

S3 wurde in keinem Test unabhängig geprüft (Thermostat schlecht zugänglich); Grafana zeigt dieselbe FRITZ!Box-Abfrage wie S2. Zwischenfall 11:21: Ein Prüfskript hat eine psql-Ausgabezeile als Auftrag gewertet und Sleipnir gesperrt; kein Auftrag, Wirkung nur in sichere Richtung, Skript korrigiert. Beobachtungen, die in die Finalisierung eingeflossen sind: irreführende Meldung „Das Thermostat meldet eine Störung“ für etwa 11 s nach einem Node-RED-Neustart; Fortschrittstexte „Das Thermostat stellt um“ und „Vom Thermostat bestätigt“ technisch unzutreffend; Kachel nannte bei Loki-Sperre keinen Grund; automatische Rückstellungen standen nur im Loki-Protokoll; ein Auftrag nach Wiederfreigabe (`134bed24`, already_set) verlängerte eine laufende Übernahme. Letzteres ist gewollt: Eine bewusste neue Bestätigung legt eine neue Endzeit fest.

## Finalisierung 26.12.2026

| Thema | Änderung |
|---|---|
| Rücklesung | Bisher galt die Empfangszeit einer 2A-Abfrage als Beobachtungszeit, eine vor dem Schreiben gestartete Abfrage konnte bestätigen. Jetzt liest der Schreibknoten in derselben FRITZ!-Sitzung selbst zurück (`getdeviceinfos` nach 0,5, 3 und 10 s, Abbruch bei passendem Wert) und meldet den Startzeitpunkt jeder Abfrage (`askedAt`). Im Aktorbetrieb bestätigt nur eine Abfrage, die nach dem Schreiben gestartet wurde. Eine fremde Änderung gilt erst nach zwei abweichenden Beobachtungen |
| Berechtigungen | siehe „Berechtigungen“, serverseitig und in der Oberfläche |
| Regeln | eine Quelle für Frontend, Backend und Gateway (siehe „Gemeinsame Regeln“) |
| Systemereignisse | siehe „Systemereignisse“ |
| Oberfläche | kompakte Kacheln, Dialog mit einer Statuszeile, Details hinter Info-Symbol, Sperrgrund sichtbar, „Wird gerade abgefragt …“ nach Neustart |
| Tests | deterministisch: C2 (Auftrag in der Sperre nie ausgeliefert, nach Ablauf `expired`, auch nach Freigabe nicht), E (403 `disabled` ohne Zeile), D2 (Loki `writeEnabled=false` → `blocked disabled`, Auftrag abgelehnt), alle Rollen, Ereignis-Protokoll, Rücklesung vor/nach dem Schreiben, Layout 390×844, 768×1024, 1024×600, 1280×800, 1920×1080 (`frontend/tests/heating-layout.mjs`) |

Schutz gegen Mehrfach- und Altaufträge unverändert: ein offener Auftrag je Gateway (Index `heating_one_open`), 120 s Laufzeit, Übergabe nur mit mehr als 30 s Rest, `expired` ist endgültig, Loki verwirft bekannte und abgelaufene IDs. Nach einer Wiederfreigabe wird deshalb nichts nachgeholt.

## Gerätestand 26.12.2026, 13:30 (nur lesend)

AIN-Zuordnung in `core.js` stimmt bei allen neun Geräten mit den Phase-2A-Daten (InfluxDB-Tags) überein. Alle melden sich, Fehlercode 0, Fenster-, Boost-, Urlaubs- und Sommermodus aus, nächster Schaltpunkt bekannt.

| Thermostat | AIN | Akku | Soll / Ist | Nächster Wechsel | Bewertung |
|---|---|---|---|---|---|
| Büro | 099950291273 | 40 % | 21 / 21 | 23:00 → 17,5 | geeignet, abgenommen |
| Küche | 099950287473 | **20 %, Batterie schwach** | 21 / 20,5 | 27.12. 00:00 → 18 | zurückstellen, bis die Batterie getauscht ist |
| Essecke | 099950283095 | 40 % | 21 / 20,5 | 22:30 → 18 | geeignet |
| Bücherecke | 099950280121 | 30 % (neue Batterie) | 21 / 22,5 | 22:30 → 18 | geeignet; Akkuanzeige nach dem Wechsel noch beobachten |
| Schlafzimmer | 099950288527 | 90 % | 17 / 18,5 | 19:00 → 19 | geeignet (vom Ferienplan ausgenommen) |
| Samu | 099950291097 | 70 % | 21 / 21 | 19:30 → 18 | geeignet |
| Smilla | 099950291298 | 60 % | 21 / 21 | 20:30 → 17,5 | geeignet |
| Sophine | 099950279651 | 60 % | 21 / 21 | 19:00 → 18,5 | geeignet |
| Silja | 099950288428 | 40 % | 21 / 21 | 19:30 → 18 | geeignet |

## Betrieb und Notabschaltung

- **Sofort alles stoppen (Sleipnir):** `ssh root@sleipnir family-heating lock` (wirkt in höchstens 2 s, keine Rückfrage). Die App lehnt danach jeden Auftrag ab und liefert keinen offenen mehr aus. Laufende Übernahmen beendet Loki trotzdem zur Endzeit.
- **Sofort alles stoppen (Loki):** Im Node-RED-Tab „Familien-App · Steuerung“ den Knopf NOTAUS drücken (sofort, übersteht Neustarts, aufheben mit „Notaus aufheben“), oder in Dockhand im Stack `Loki/nodered` `FAMILY_2B_WRITE=false` setzen und neu ausrollen (etwa 10 s). Solange Loki gesperrt ist, schreibt es nichts, auch keine Rückstellung; die Übernahme bleibt gespeichert, die FRITZ!Box kehrt spätestens am nächsten Schaltpunkt selbst zum Programm zurück. Nach dem Aufheben holt Loki eine inzwischen fällige Rückstellung **sofort** nach, wenn das Gerät noch den Übernahmewert zeigt und derselbe Schaltpunkt gilt (am 26.12. belegt); sonst schreibt es nichts und meldet `restore_unverified`, liegt der Schaltpunkt näher als 2 Minuten, `program_took_over`. Das Aufheben kann also selbst einen Schreibbefehl auslösen.
- **Ein Gerät herausnehmen:** in `FAMILY_2B_DEVICES` streichen und neu ausrollen; die Kachel zeigt dann „Für diesen Raum noch nicht freigegeben“.
- **Küche nachträglich freigeben (nach dem Batteriewechsel):**
  1. Batterie prüfen, nur lesend: in `heating_devices` muss `thermostat_kueche` `reachable=true`, `batteryLow=false` und einen frischen `observedAt` zeigen (Bücherecke sprang nach dem Wechsel am 26.12. von 1 % auf 30 %).
  2. Keine offene Übernahme und kein offener Auftrag (Loki `state.json`: kein `hold`/`pending`; `heating_commands` ohne offenen Status).
  3. Auf Loki die Compose-Datei sichern: `docker exec dockhand cp -p /app/data/stacks/Loki/nodered/compose.yaml /app/data/stacks/Loki/nodered/compose.yaml.vor-kueche-<Datum>` (enthält Zugangsdaten, Rechte 600).
  4. `~/family-loki-env-acht.sh` erlaubt nur die bisherige Achter-Liste. Kopie mit der Neuner-Liste anlegen (in der `case "$DEV"`-Zeile ergänzen) und ausführen: `sh ~/family-loki-env-neun.sh full true fritz thermostat_buero,thermostat_essecke,thermostat_buecherecke,thermostat_schlafzimmer,thermostat_samu,thermostat_smilla,thermostat_sophine,thermostat_silja,thermostat_kueche`. Das Skript ändert nur `FAMILY_2B_DEVICES`, erstellt Node-RED über Dockhand neu und meldet, ob Tokens und übrige Umgebung unverändert sind.
  5. Danach nur lesend prüfen: im Snapshot `heating_control` hat `thermostat_kueche` kein `blocked` mehr, Telemetrie und Steuer-Sync laufen (Alter unter 90 s), auf Loki `docker logs node-red | grep -c 'Sollwert schreiben'` seit dem Neustart 0. Ein eigener Praxistest ist nicht nötig; die erste echte Änderung in der Küche zeigt die Rücklesung in der App.
  Sleipnir bleibt dabei unverändert `released`.
- **Wieder freigeben:** nur bewusst, in dieser Reihenfolge: Loki `FAMILY_2B_WRITE=true`, dann Sleipnir `family-heating release` (Eingabe FREIGEBEN). Offene oder abgelaufene Aufträge werden nicht nachgeholt.
- **Nachsehen:** `journalctl CONTAINER_NAME=family-backend-1 --since today | grep '\[heating\]'` zeigt Aufträge (`command`) und Systemereignisse (`event`). Auf Loki `docker logs node-red | grep 'FRITZ! thermostat'` zeigt jeden Schreibbefehl.

## Abschluss 26.12.2026

Die Heizungsintegration ist abgeschlossen und im regulären Familienbetrieb. Freigegeben sind acht Thermostate: Büro, Essecke, Bücherecke, Schlafzimmer, Samu, Smilla, Sophine und Silja. Die **Küche** bleibt bis zum Batteriewechsel ausgeschlossen (Batterie 20 %, `batteryLow`). Wie sie danach dazukommt, steht unter „Bedienung und Grenzen“.

### Betriebszustand ab 21:00

| Ebene | Stand |
|---|---|
| Sleipnir | `family-heating status`: `released`, konsistent. Backend `main-90ee143` |
| Loki | `FAMILY_2B_MODE=full`, `WRITE=true`, `ACTUATOR=fritz`, `DEVICES` = die acht Thermostate, Node-RED neu erstellt 20:59:31 |
| Snapshot | `writeEnabled=true`, acht Geräte ohne `blocked`, Küche `unverified` |
| Geräte | alle neun erreichbar, Daten unter 90 s alt |
| Aufträge | 11 bestätigt, 1 abgelaufen, keiner offen; kein NOTAUS, keine Übernahme |
| Freigabe selbst | kein Schreibbefehl ausgelöst (`Sollwert schreiben` seit dem Neustart: 0) |

Sicherungen: Loki-Compose `/app/data/stacks/Loki/nodered/compose.yaml.vor-acht-20261226T2000` (im Dockhand-Volume, Rechte 600). Node-RED-Flows vor dem Gateway-Update `~/Dokumente/Backups/loki-nodered/flows-20261226T152025Z-vor-2b.json`.

### Datenlücke nach Backend-Neustart (PR #18)

Nach der Freigabe um 15:09 zeigte die Seite fünf Minuten lang acht Thermostate als „Veraltet“ und „Die Heizungssteuerung ist gerade nicht erreichbar“. Ursache: Während das Backend neu erstellt wird, landen Lokis POSTs beim Frontend-Router, und dessen Forward-Auth antwortet mit 401. Loki hielt einen einzelnen 4xx für einen Tokenfehler und pausierte 300 s, in Steuerung und Telemetrie gleichermaßen. PR #17 war nicht beteiligt. Seit PR #18 (`90ee1432`) folgt die lange Pause erst ab dem vierten 4xx in Folge. Gemessen beim Deploy um 17:21:55: Die Steuerung war nach 20 s wieder da, die Telemetrie nach 60 s (vorher 5½ min). Details und die mögliche Traefik-Verbesserung stehen in `Heizung-Loki-Gateway.md`.

### Funktionstest Essecke

| Schritt | Ergebnis |
|---|---|
| Änderung 21,5 °C bis 19:50 (`fba2b752`, 18:50) | Rücklesung 18:50:10 bestätigt, am Gerät angekommen (Funk etwa 15 min) |
| NOTAUS auf Loki (18:51) | `halted`, `writeEnabled=false`, App ohne Bedienung |
| Endzeit unter NOTAUS (19:50) | keine Rückstellung, kein Schreibbefehl, Übernahme gespeichert |
| NOTAUS aufgehoben (19:52) | Rückstellung auf 21 °C sofort nachgeholt (19:52:57), bestätigt, `restored` im Snapshot und genau einmal als `[heating] event` mit `commandId` im Backend-Protokoll |
| Änderung 21,5 °C (`17169be8`, 20:49) und „Zurück zum Programm“ (`2ad51983`, 20:57) | beide ohne PIN, Rücklesung bestätigt, FRITZ! wieder 21 °C |

### Einschränkungen

- **Echte Kindersitzung nicht praktisch geprüft.** Als Auslöser trägt das Backend den angemeldeten Benutzer der Sitzung ein (`session.userId`). Alle Testaufträge liefen unter einer Eltern-Sitzung mit gewähltem Kinderprofil und damit als `parent`. Kinder melden sich mit ihrer NFC-Figur höchstens 30 s an, eine Heizungsänderung in dieser Zeit ist im Alltag unwahrscheinlich. Automatisiert geprüft ist in `backend/test/heatingControl.test.cjs` nur ein Teil: Ein Kind bekommt in der Ansicht eine Freigabe angeboten, `canPlan=false`, `maxC=23`, und ein Urlaubsplan wird mit 403 abgelehnt. Ein **erfolgreich** abgesendeter Auftrag aus einer Kindersitzung kommt in keinem Test vor. Laut Code ist er zulässig (Mitgliederprüfung `parent`/`child`, PIN nur für Urlaubspläne). Das ist kein Freigabeblocker. Tritt im Betrieb ein Problem auf, wird es gezielt behoben.
- Nach einem Backend-Neustart kann „Veraltet“ noch bis zu etwa 15 s aufblitzen (Telemetrie-Spitzenalter 103 s gegenüber der Schwelle von 90 s).
- Vom FRITZ!Box-Sollwert bis zum Thermostat können bis zu 15 min vergehen. Die Bestätigung in der App bezieht sich auf die FRITZ!Box.

### Offen nach dem Abschluss (keine Blocker)

- Küche nach dem Batteriewechsel freigeben (Ablauf oben).
- Möglich, nicht geplant: Traefik soll bei nicht verfügbarem Backend auf den Sync-Pfaden 503 statt des irreführenden 401 liefern.
