# Heizungssteuerung · Loki-Gateway, Betriebsarten und Inbetriebnahme

Stand 24.12.2026. Ergänzt `docs/Heizung-Phase-2B.md` (Vertrag App ↔ Loki) um die Loki-Seite, die Freigabe auf Sleipnir und den Inbetriebnahmeplan.

## Überblick

```
Familien-App (Browser, Eltern-PIN, CSRF, Idempotenzschlüssel)
  → Backend auf Sleipnir: POST /api/heating/commands → Warteschlange heating_commands (PostgreSQL)
  ← Loki holt alle 15 s ab: POST /api/smarthome/v2/heating/sync (Bearer-v2-Token, nur ausgehend von Loki)
Loki / Node-RED, Tab „Familien-App · Steuerung“ (loki/heating-gateway)
  → prüft erneut, journalisiert und speichert vor jeder Ausgabe (/data/family-heating-2b/state.json)
  → eigener FRITZ!-Schreibknoten mit eigener Anmeldung (nur Variante mit Aktor) oder Simulation
  ← Rücklesen über die vorhandenen getDevice-Abfragen aus „Flow 2“ (Abzweig im Tab „Familien-App“)
  → Ergebnis im nächsten Sync: confirmed / rejected / uncertain / overridden / stored
```

Die App baut keine Verbindung zu Loki auf. Loki braucht nur ausgehend HTTPS zu `family.skords.de`.

## Funktionen

| Funktion | Umsetzung |
|---|---|
| Anzeige | 13 Geräte über v1-Telemetrie (Phase 2A), 9 Thermostate zusätzlich mit Steuerstand (Soll, nächster Schaltpunkt, Sperrgrund, letzte Aktion) |
| Vorübergehende Änderung | `setTarget` 18–23 °C in 0,5-Schritten bis zum nächsten FRITZ!-Schaltpunkt |
| Zeitlich begrenzt | `setTarget` mit `untilAt` (in der App 1–4 Stunden, mindestens 10 min, spätestens 2 min vor dem Schaltpunkt; Grenzen aus `shared/constants/heatingRules.json`, beim Installieren eingebettet). Loki stellt zur Endzeit den vorher beobachteten Programmwert wieder her |
| Zurück zum Programm | `restoreProgram`: Loki setzt den vor der manuellen Änderung beobachteten Programmwert. Nur solange derselbe Schaltpunkt gilt, sonst `restore_unverified` |
| Ferien zu Hause | Plan in Loki (Revision), werktags 08:00–08:15 Übernahme nach beobachtetem Absenken von ≥ 21 °C, Rückgabe 13:00 Wohnbereich, 13:30 Kinderzimmer, 15:00 Büro. Nie Schlafzimmer, keine Nachholung, Wochenende nach Programm. Storno gibt laufende Übernahmen sofort zurück |
| Rückbestätigung | Erfolg nur nach Rücklesen des Sollwerts durch eine Abfrage, die **nach** dem Schreiben gestartet wurde. Der Schreibknoten liest selbst zurück (siehe unten) und meldet je Abfrage den Startzeitpunkt `askedAt`; 2A-Beobachtungen zählen im Aktorbetrieb nicht als Beleg. Kein passendes Rücklesen in 150 s: `uncertain`. Fremde Änderung erst nach zwei abweichenden Beobachtungen: `overridden` |
| Systemereignisse | `restored`, `restore_uncertain`, `restore_unverified`, `program_took_over`, `overridden` mit Bezug auf den ursprünglichen Auftrag, im Sync als `events` (höchstens 64, 26 h), im Backend genau einmal als `[heating] event` protokolliert. Kein neuer Auftrag |
| Doppelausführung | Auftrags-ID wird vor der Ausgabe dauerhaft gespeichert (Write-ahead). Erneut angebotene IDs werden ignoriert. Aufträge, die vor dem Start des Prozesses ausgestellt wurden, werden abgelehnt |
| Neustart Loki | Offene Schreibvorgänge werden als `uncertain` gemeldet, nie wiederholt. Plan, Revision, Journal, Übernahmen und NOTAUS überstehen den Neustart. Beschädigte Zustandsdatei: kein Sync mehr (Revision 0 würde sonst die Historie überschreiben) |
| Verbindungsabbruch | Loki wiederholt nach 15, 30, 60 s. Ein zugestellter, aber unbestätigter Auftrag wird in der App „ungeklärt“ und sperrt, bis der Beleg nachkommt |
| Neustart des Backends auf Sleipnir | Während der Container neu erstellt wird und noch nicht `healthy` ist, entfernt Traefik die Sync-Router. Lokis POST landet dann beim Frontend-Router, dessen Forward-Auth für `/api/*` mit 401 antwortet (Access-Log: `RouterName family-frontend@docker`, `OriginStatus 0`). Deshalb gilt ein 4xx (außer 429) erst ab dem vierten Mal in Folge als dauerhafter Vertrags- oder Tokenfehler und führt dann zu 300 s Pause. Davor wiederholt die Steuerung nach 15, 30, 60 s und die Telemetrie (Phase-2A-Knoten „Antwort und Wartezeit“, vom Installer mitgepflegt) nach 30, 60, 120 s. Bis 26.12. reichte ein einziger 401, um Telemetrie und Steuerung fünf Minuten anzuhalten. Die App zeigte dann alle Thermostate als „Veraltet“ und „Die Heizungssteuerung ist gerade nicht erreichbar“ |
| Nicht erreichbare Geräte | `no_data` (nach einem Neustart noch keine Beobachtung, in der App „Wird gerade abgefragt …“), `offline`, `fault_or_unknown`, `protected_or_unknown` (Fenster, Boost, Urlaub, Sommer, Ein/Aus), `stale` (> 90 s) sperren das Gerät in App und Loki |
| Berechtigungen | Raumänderungen und „Zurück zum Programm“ für angemeldete Familienmitglieder ohne PIN; Ferien nur mit Eltern-Sitzung oder Wanddisplay und persönlicher Eltern-PIN. Immer Origin, CSRF, Idempotenz, eine Minute zwischen Aufträgen (Einzelheiten `docs/Heizung-Phase-2B.md`) |

## Sicherheitsebenen

Ein Heizkörper wird nur verstellt, wenn **alle** Ebenen freigeben:

1. **Backend-Flags** in `compose.yaml` auf Sleipnir: `HEATING_CONTROL_P0=false`, `HEATING_CONTROL_WRITE=true`, `HEATING_CONTROL_RELEASE=approved`, `HEATING_RELEASE_FILE=/run/family/heating-mode`.
2. **Betreiberdatei** `/etc/family/heating-mode` mit Inhalt `released`. Das Backend liest sie alle 2 s (Mount `/etc/family:/run/family:ro`). Jeder andere Inhalt, eine fehlende oder unlesbare Datei sperren.
3. **Loki-Konfiguration** (Umgebung des Node-RED-Containers): `FAMILY_2B_ENABLED=true`, `FAMILY_2B_MODE=full`, `FAMILY_2B_WRITE=true`, dazu NOTAUS nicht aktiv und Zustandsdatei schreibbar.
4. **Gerätefreigabe auf Loki**: `FAMILY_2B_DEVICES` (kommagetrennte IDs, z. B. `thermostat_buero`).
5. **Aktor vorhanden**: Nur die mit `--actuator` installierte Tab-Variante enthält einen FRITZ!-Schreibknoten. Davor prüft „Aktor-Schutz“ bei jeder Nachricht erneut `FAMILY_2B_ACTUATOR=fritz`, Gerätefreigabe, AIN, Wertebereich und die Frist des Befehls.

### FRITZ!-Schreibpfad

Der Knoten „FRITZ! Sollwert schreiben“ (`loki/heating-gateway/fritz-write.js`) ersetzt seit 2026-12-24 die Aktion `setTempTarget` von `node-red-contrib-fritzapi`. Grund: Ein isolierter Test auf Loki (Produktions-Image, simulierte FRITZ!Box) zeigte, dass dieser Knoten

- keine Zeitgrenze hat und alle Aufrufe über die gemeinsame Verbindung „Fritzbox“ nacheinander abarbeitet. Ein hängender Schreibbefehl hält alle 27 übrigen FRITZ!-Abfragen auf und kann Minuten später noch ausgeführt werden.
- den Schreibbefehl nach einer neuen Anmeldung (403, Login-Seite) ein zweites Mal sendet.
- Fehler nur als „Unhandled rejection“ ins Log schreibt. Einen Neustart von Node-RED löste das im Test nicht aus (bluebird-Promises), kontrolliert ist es trotzdem nicht.

Der eigene Schreibpfad:

- meldet sich für jeden Befehl selbst an (eigene Sitzung, MD5-Challenge-Response, Abmeldung danach) und nutzt die Verbindung „Fritzbox“ der übrigen Flows nicht.
- sendet genau eine Anfrage `sethkrtsoll`. Es gibt keine Wiederholung und keine Warteschlange: Ein zweiter Befehl während eines laufenden Schreibvorgangs wird verworfen.
- sendet nichts mehr nach Ablauf der Frist (`notAfter`, 15 s nach der Ausgabe durch das Gateway).
- begrenzt die Anmeldung auf 5 s je Anfrage und den Schreibvorgang auf 8 s.
- fängt jeden Fehler ab: `write()` liefert immer ein Ergebnis, nie eine Ausnahme. Das Ergebnis (`sent`, `not_sent`, `unknown` mit Grund) steht im Knotenstatus und im Log. Passwort und Sitzungs-ID kommen dort nicht vor.

Das Ergebnis ist nur eine Information. Ob ein Befehl als bestätigt gilt, entscheidet die Rücklesung: Nach `sent` oder `unknown` gibt der Knoten den Schreibweg frei und fragt in derselben Sitzung `getdeviceinfos` für dieses Gerät ab, nach 0,5, 3 und 10 s, bis der Sollwert passt (höchstens drei Abfragen, je 5 s Zeitgrenze, nur lesend). Jede Antwort geht mit dem Startzeitpunkt der Abfrage (`askedAt`) an das Gateway (`topic: 'readback'`). Nur eine nach dem Schreiben gestartete Abfrage mit passendem Sollwert und unverändertem Schaltpunkt ergibt `confirmed`, sonst nach 150 s `uncertain`. Damit kann keine Abfrage, die vor dem Schreiben lief, einen Befehl bestätigen.

Zugang: derselbe FRITZ!Box-Benutzer wie die vorhandene Verbindung „Fritzbox“ (Recht „Smart Home“), aber eine eigene Anmeldung je Schreibbefehl, unabhängig von deren Sitzung und Warteschlange. Ein zusätzliches FRITZ!Box-Konto ist nicht nötig: Rechte und Wirkung sind dieselben, eine zweite parallele Sitzung desselben Benutzers stört die bestehende nicht. Die Zugangsdaten liegen im vorhandenen, verschlüsselten Zugangsdatenspeicher von Node-RED (`flows_cred.json`) als Tab-Umgebungsvariablen vom Typ „Credential“, nicht im Flow, nicht in Dockhand und nicht in der Container-Umgebung:

| Variable (Tab „Familien-App · Steuerung“) | Inhalt |
|---|---|
| `FAMILY_2B_FRITZ_URL` | Adresse der Verbindung „Fritzbox“, vom Installer übernommen (nur Schema, Host, optional Port) |
| `FAMILY_2B_FRITZ_USER` | Credential: Benutzer der Verbindung „Fritzbox“ |
| `FAMILY_2B_FRITZ_PASSWORD` | Credential: dessen Passwort |

Fehlt eine davon, schreibt der Knoten nichts (`not_sent (config)`). Den Wert direkt aus der Verbindung zu lesen, erlaubt Node-RED einem Funktionsknoten nicht; eine einzige gemeinsame Quelle ginge nur, wenn die bestehende Verbindung selbst auf `${…}`-Variablen umgestellt würde (Eingriff in alle FRITZ!-Flows, Neustart aller Flows). Deshalb kopiert `fritz-login.cjs` den Zugang einmalig ohne Ausgabe aus der Verbindung in den Tab, und `fritz-login.cjs compare` meldet, ob beide noch übereinstimmen (nur „gleich“/„VERSCHIEDEN“). Wird das Passwort des Benutzers geändert, danach die Übernahme wiederholen:

```sh
ssh loki 'docker exec -i node-red node - export' < loki/heating-gateway/fritz-login.cjs \
  | NODE_RED_TOKEN=… node loki/heating-gateway/install.cjs --url http://loki.local:1880 --actuator --fritz-credentials-stdin --apply
ssh loki 'docker exec -i node-red node - compare' < loki/heating-gateway/fritz-login.cjs
```

Ohne `--actuator` und mit `FAMILY_2B_ACTUATOR=simulated` simuliert Loki das Schreiben: Der Sollwert erscheint in App und Rücklesung bis zum nächsten Schaltpunkt, an den Geräten ändert sich nichts.

## Betriebsarten auf Sleipnir

| Betreiberdatei | Backend-Flags | Loki `FAMILY_2B_MODE` | Bedeutung |
|---|---|---|---|
| fehlt oder `p0` | P0=true, WRITE=false, RELEASE=disabled | `p0` | Heute. Nur Beobachtung, Loki darf nur Revision 0 ohne Belege senden |
| `locked` | P0=false, WRITE=false, RELEASE=disabled | `full` | Gesperrt nach erster Nutzung. Status, Plan und Belege laufen, keine neuen Aufträge |
| `released` | P0=false, WRITE=true, RELEASE=approved + Datei | `full` | Freigegeben |

Passt Loki nicht zur App (z. B. `full` gegen P0), lehnt das Backend die Syncs mit 400 ab. Das ist sicher, die Statusanzeige fehlt dann. Zurück nach P0 geht nur, solange es nie einen Auftrag gab (`family-heating observe`).

### family-heating (Sleipnir, nur root)

```sh
family-heating status    # Betreiberdatei, Compose-Flags, laufendes Backend, Aufträge, Konsistenz
family-heating lock      # NOTABSCHALTUNG
family-heating release   # Freigabe, interaktiv mit Eingabe FREIGEBEN
family-heating observe   # zurück nach P0, nur ohne Auftragshistorie
```

`release` verlangt ein laufendes Backend mit Image-Label `de.skords.family.heating-contract` ≥ 2 und `ENABLED=true`, sichert `compose.yaml` nach `.deploy-backups/<zeit>-heating-release`, setzt Flags und Mount, schreibt die Datei und erstellt nur das Backend neu. Scheitert etwas, setzt es `locked` und stellt die Compose-Datei wieder her.

### Deployment und Rollback

`deploy.sh` liest die Betreiberdatei einmal unter der Deploy-Sperre und bricht ab, wenn die gerenderte Konfiguration nicht exakt zur Betriebsart passt, die Datei nicht root gehört, für andere schreibbar, ein Symlink ist oder einen unbekannten Inhalt hat. Außerhalb von P0 akzeptiert es nur Backends mit Heizungsvertrag ≥ 2, auch beim Rollback. Es ändert weder Datei noch Flags. Ein Rollback (`deploy.sh rollback <sicherung>`) setzt nur die Image-Digests der Sicherung und durchläuft alle Prüfungen eines Deployments. Heizungswerte und Tokens aus der Sicherung werden nie übernommen. Datenbankmigrationen sind für die Heizungsintegration nicht nötig (Schema 3 bleibt). Aufträge liegen als JSONB vor, die neuen Aktionsarten brauchen keine Spalte.

### Mögliche spätere Infrastrukturverbesserung: 401 bei nicht verfügbarem Backend

Ist das Backend nicht `healthy` (Neustart, Deploy, Absturz), fallen die Router `family-control` und `family-heating` weg, weil Traefik den Dienst ohne gesunde Instanz nicht mehr anbietet. Die Anfrage passt dann nur noch auf den Catch-all `family-frontend` (`Host(family.skords.de)`). Dessen Forward-Auth ist ebenfalls das Backend (Alias `family-rc4-auth`) und antwortet für `/api/*` ohne Sitzung mit 401. Ein „Backend nicht erreichbar“ sieht für Loki deshalb wie „Token abgelehnt“ aus.

Der Gateway fängt das seit 26.12. ab: Die lange Pause kommt erst ab dem vierten 4xx in Folge (siehe Tabelle oben). Die saubere Lösung läge in Traefik: Ein gesunder Router sollte auf diesen beiden Pfaden 503 liefern, statt sie an den Frontend-Router durchfallen zu lassen. Möglich wäre etwa ein eigener Fallback-Dienst mit gleicher Regel und niedrigerer Priorität oder ein Errors-Middleware. Das ist bewusst nicht umgesetzt, weil die Auswirkung mit dem Gateway-Fix nur noch kurz ist. Es bleibt ein Kandidat für eine spätere Überarbeitung der Traefik-Konfiguration.

## Notabschaltung

| Hebel | Wirkung | Dauer |
|---|---|---|
| Loki: Knopf **NOTAUS** im Tab „Familien-App · Steuerung“ | Keine Ausgabe mehr, `writeEnabled=false`, übersteht Neustarts. Aufheben mit „Notaus aufheben“ | sofort |
| Sleipnir: `family-heating lock` | Betreiberdatei `locked` (App nimmt binnen 2 s keine Aufträge mehr an), danach Flags gesperrt und Backend neu erstellt | 2 s / ≤ 3 min |
| Loki: `FAMILY_2B_WRITE=false` und Container neu starten | Kein Schreiben mehr, Status läuft weiter | ≤ 1 min |
| Sleipnir: `docker stop family-backend-1` | App komplett aus, auch keine Anzeige | sofort |

Laufende Übernahmen (Ferien, Endzeit) bleiben bei NOTAUS stehen. Die FRITZ! kehrt spätestens am nächsten Schaltpunkt zum Programm zurück.

## Installation auf Loki

Voraussetzung im Node-RED-Container (gleiche Stelle wie `FAMILY_TELEMETRY_TOKEN` für Phase 2A):

```sh
FAMILY_HEATING_CONTROL_TOKEN=<v2-Token, identisch mit Sleipnir, ≠ v1-Token>
FAMILY_2B_ENABLED=true          # ohne: Tab sendet nichts
FAMILY_2B_MODE=p0               # passend zur Betreiberdatei auf Sleipnir
FAMILY_2B_WRITE=false
FAMILY_2B_ACTUATOR=simulated
FAMILY_2B_DEVICES=              # leer: kein Thermostat freigegeben
```

Tab einspielen (vom Arbeitsrechner, Admin-API von Loki):

```sh
node loki/heating-gateway/install.cjs                 # Probelauf: Sicherung, Plan, Invarianten
node loki/heating-gateway/install.cjs --apply         # ohne Aktor
node loki/heating-gateway/install.cjs --actuator --apply   # erst zur Freigabe, Schritt 3
node loki/heating-gateway/install.cjs --remove --apply     # vollständiger Rückbau
```

Das Skript sichert die laufenden Flows nach `~/Dokumente/Backups/loki-nodered/` (Modus 600), prüft, dass alle Knoten außerhalb des neuen Tabs bytegleich bleiben (einzige Änderung im Phase-2A-Tab: ein zusätzlicher Ausgang an „FRITZ! getDevice × 9“ zu einem Link-Knoten), deployt mit `Node-RED-Deployment-Type: nodes` (nur geänderte Knoten starten neu) und der gelesenen Revision und liest das Ergebnis zurück.

**Hinweis:** Die Admin-API von Node-RED auf Loki ist derzeit ohne Anmeldung aus dem LAN erreichbar (`adminAuth` nicht gesetzt). Wer im LAN ist, kann Flows lesen und ändern, also auch die FRITZ!-Steuerung. Vor der Freigabe der Aktorausgabe `adminAuth` in `settings.js` aktivieren. `install.cjs` unterstützt dann `NODE_RED_TOKEN`.

## Prüfungen

| Prüfung | Datei | Umfang |
|---|---|---|
| Kern | `loki/heating-gateway/test/core.test.cjs` | Konfiguration, P0, Bestätigung, Rücklesen, Ablehnungen, Neustart, Endzeit, Programm, Ferien (Übernahme, Rückgabe, Storno, keine Nachholung, Wochenende) |
| Flow | `loki/heating-gateway/test/flow.test.cjs` | Knoten, Varianten, Installationsplan (Rückbau exakt), Funktionsknoten mit Datei-Persistenz, Aktor-Schutz mit Frist, beschädigte Datei, Schreibknoten wie in Node-RED (Status, Log, eingegrenzte Fehler) |
| FRITZ!-Schreibpfad | `loki/heating-gateway/test/fritz-write.test.cjs` | Gegen eine simulierte FRITZ!Box über HTTP: AVM-Anmeldung, Kodierung, Anmeldefehler, Nichterreichbarkeit, HTTP 500, Reset, Hänger, Riesenantwort, Tropfantwort, 403/Login-Seite ohne Wiederholung, Frist, parallele Befehle, ungültige Befehle und Konfiguration, defekte HTTP-Bibliothek. Prüft je Fall: höchstens eine Schreibanfrage, Zeitgrenze, keine Ausnahme und keine unbehandelte Rejection, keine Geheimnisse im Ergebnis |
| FRITZ!-Zugang | `loki/heating-gateway/test/fritz-login.test.cjs` | Zugang der Verbindung „Fritzbox“ aus dem Node-RED-Format entschlüsseln, Ausgabe nur in eine Pipe, Fehlermeldungen ohne Geheimnisse, Vergleich Tab und Verbindung, IDs wie im Flow; Installer: Zugang nur im Deploy-Request, nie im Plan oder in der Sicherung |
| Kette | `loki/heating-gateway/test/e2e.test.cjs` | Browser-Aufrufe → Backend → Warteschlange (PGlite) → Gateway → simulierter FRITZ! → Rücklesen. 13 Szenarien inkl. Verbindungsabbruch, Neustart, Offline, Ferien, alle Notabschaltungen, falscher Token |
| Node-RED | `loki/heating-gateway/test/nodered-e2e.cjs` | Gleiche Kette in Node-RED 5.0.12 in Echtzeit mit dem echten Schreibknoten gegen eine simulierte FRITZ!Box (Anmeldung mit dem Zugang aus dem Zugangsdatenspeicher des Tabs, auch nach dem Neustart): echter Neustart, hängender Schreibvorgang (kein Neustart, keine Wiederholung, Lese-Flow läuft weiter, App zeigt „unsicher“), NOTAUS |
| Deployment | `scripts/ci/test-deploy-guard.sh` | 89 Fälle, davon Betriebsarten, Widersprüche, Dateirechte, Vertragslabel, Rollback nur über Images, `family-heating` |

## Inbetriebnahmeplan

Jeder Schritt mit Freigabe. Zwischen den Schritten bleibt der vorherige Zustand stabil.

0. **Vorbereitung (ohne Aktor).** PR mergen (automatisches Deployment, Betriebsart bleibt `p0`). Auf Sleipnir `deploy/sleipnir/install-deploy-user.sh --update`. Auf Loki Umgebung wie oben mit `FAMILY_2B_MODE=p0`, Tab ohne Aktor installieren. Erwartet: App zeigt Steuerstand der 9 Thermostate, v1-Telemetrie unverändert, `family-heating status` konsistent `p0`.
1. **Ende-zu-Ende ohne Aktorausgabe in Produktion.** Freigabe nötig, weil das Backend dafür schreiben muss. Loki: `FAMILY_2B_MODE=full`, `FAMILY_2B_WRITE=true`, `FAMILY_2B_ACTUATOR=simulated`, `FAMILY_2B_DEVICES=` ein Thermostat. Sleipnir: `family-heating release`. In der App einen Sollwert, eine Endzeit, „Zurück zum Programm“ und einen Ferienplan in der Zukunft testen. Erwartet: „Sollwert bestätigt“ mit simuliertem Wert, an den Geräten keine Änderung (FRITZ!-Oberfläche).
2. **Ausdrückliche Freigabe** des echten Aktors durch dich, mit Wahl des Heizkörpers. Vorher `adminAuth` auf Loki.
3. **Ein Heizkörper.** Tab mit `--actuator --fritz-credentials-stdin` installieren (Zugang aus der Verbindung „Fritzbox“, siehe FRITZ!-Schreibpfad), `fritz-login.cjs compare` meldet „gleich“. `FAMILY_2B_ACTUATOR=fritz`, `FAMILY_2B_DEVICES=<gewählter Thermostat>`. Knotenstatus „FRITZ! Sollwert schreiben“ ist leer, keine Warnung.
4. **Prüfung.** Sollwert um 0,5 °C ändern, in der FRITZ!-Oberfläche und in der App „Sollwert bestätigt“ prüfen. Endzeit 1 Stunde testen.
5. **Reguläres Programm.** „Zurück zum Programm“ auslösen, FRITZ! zeigt wieder den Programmwert.
6. **Notabschaltung.** NOTAUS auf Loki: App sperrt. Aufheben. `family-heating lock`: App sperrt binnen Sekunden, `status` konsistent `locked`. Danach `family-heating release`.
7. **Übrige Heizkörper.** Gesonderte Freigabe, dann `FAMILY_2B_DEVICES` erweitern. **Erledigt am 26.12.2026:** acht Thermostate freigegeben, die Küche folgt nach dem Batteriewechsel (siehe `Heizung-Phase-2B.md`, Abschluss).

Rückweg jederzeit: `family-heating lock`, auf Loki NOTAUS oder `install.cjs --remove --apply`. Die Tabellen bleiben erhalten.
