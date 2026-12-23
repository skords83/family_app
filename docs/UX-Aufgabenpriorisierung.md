# Visuelle Aufgabenpriorisierung · Kinderseite und Dashboard

Stand 23.12.2026 (Runde 2) · Branch `feature/ux-task-prioritization`, aufgesetzt auf RC4a (`3dfeb4cc`, enthält Heizung 2A und 2B). Nur Darstellung: Donetick-API, NFC, Punkte, Elternbestätigung, Kino, Heizung, Ferienmodus und Node-RED sind unverändert.

## Gruppen

`frontend/components/taskGroups.ts` ordnet jede offene Aufgabe genau einer Gruppe zu. Grundlage sind Berliner Datum und Uhrzeit (`Europe/Berlin`).

| Reihenfolge der Prüfung | Gruppe | Anzeige Kinderseite |
|---|---|---|
| erledigt | Geschafft | grüne Liste mit Punkten |
| wartet auf Elternbestätigung | Geschafft | Sanduhr + „Wartet auf Eltern“ |
| blockiert (Übermittlung unklar) | Jetzt erledigen | „Eltern fragen“, nie ausgeblendet |
| früherer Tag, Titel auf der Nachhol-Liste | Noch nachholen | „Nachholen · von gestern“ |
| früherer Tag, sonst | Zeit vorbei | „Nicht mehr möglich · von gestern“ |
| heute, nach `due` | Zeit vorbei | „Zeit vorbei“ |
| heute, vor `start` | Kommt später | eingeklappt, Anzahl und „ab HH:MM“ |
| sonst (auch ohne Zeitfenster) | Jetzt erledigen | volle Karte |

Reihenfolge auf der Kinderseite: Jetzt erledigen · Noch nachholen (ausgeklappt) · Kommt später (eingeklappt) · Geschafft! · Zeit vorbei (eingeklappt, grau, mit Anzahl, ohne Erledigt-Knopf). Leere Gruppen entfallen.

Die Nachhol-Liste spiegelt `backend/src/lib/donetickActions.ts`. Ein Test vergleicht beide Listen. Der Server verlangt auch beim Nachholen, dass die heutige Startzeit erreicht ist. Die Karte zeigt dann „Ab HH:MM“.

Zeitliche Einordnung und Aktionsberechtigung sind getrennt. Den Erledigt-Knopf gibt es weiterhin nur bei gültiger NFC-Freigabe und `available` vom Server. Ohne Freigabe zeigt eine aktuelle Aufgabe „Figur auflegen“. Gibt der Server eine Aufgabe trotz abgelaufener lokaler Zeit frei, entscheidet der Server.

## Aktualisierung

`useBerlinClock` rendert direkt nach jeder Minutengrenze neu und zusätzlich bei Rückkehr in den sichtbaren Tab. Damit wechseln Aufgaben beim Beginn oder Ablauf eines Zeitfensters und beim Tageswechsel ohne Neuladen die Gruppe. Abschluss, Elternbestätigung, Rückgabe und NFC-Scan laufen über die bestehenden Abrufe (SSE-Ereignis, 8 s mit Freigabe, Board alle 20 s). Liegt das lokale Datum nach dem des letzten Berichts, gilt das lokale Datum.

## Dashboard

`frontend/components/DashboardTaskList.tsx` zeigt je Kind:

1. **Jetzt erledigen** – fett, oben.
2. **Noch nachholen** – warme Überschrift, Hinweis „Nachholen“.
3. **Eltern bestätigen** – vom Kind erledigt, „Wartet auf Eltern“.
4. „Später · N Aufgaben · ab HH:MM“ als eine Zeile.

Überschriften erscheinen nur, wenn mehr als eine dieser Gruppen belegt ist (20 px, Kleinbuchstaben-Versal). Abgelaufene, nicht nachholbare Aufgaben stehen nicht auf dem Dashboard, sondern nur auf der Kinderseite. Sie zählen weiter in „X von Y erledigt“ und im Fortschrittsring. Bleibt nur Abgelaufenes übrig, steht dort „Gerade nichts offen“.

Platzvergabe (`planTaskList`): Passt nicht alles, gilt die Rangfolge Jetzt → Nachholen → Eltern bestätigen. Die Später-Zeile bleibt, solange daneben mindestens eine aktuelle Aufgabe passt, sonst weicht sie zuerst. Die oberste Gruppe verliert bei Platzmangel ihre Überschrift. „+ N weitere“ zählt jede ausgeblendete Aufgabe genau einmal (ohne Abgelaufene). Ein Test prüft das für alle Höhen von 0 bis 400 px.

Der Kartenkopf zeigt „Aufgaben öffnen ›“ erst ab 1200 px Breite, darunter nur „›“ (die ganze Karte ist der Link). Das spart bei 1024×600 eine Zeile je Karte.

## Linke Dashboard-Spalte

Reihenfolge von oben: Geburtstagshinweis (nur wenn vorhanden) · Termine heute · Essen heute · Müllabfuhr. Keine neuen Datenquellen; Logik in `frontend/components/widgets/dayPlan.ts`.

- **Termine heute**: Ganztägiges als kleine Chips, dann zeitgebundene Termine chronologisch. Der laufende bzw. nächste Termin ist hervorgehoben („Als Nächstes · in 25 Min.“ bzw. „Läuft gerade“). Vergangene Termine werden nur gezählt („· 1 vorbei“). Darunter bis zu drei Termine von morgen (gedämpft). Ohne Termine eine Zeile. Mehrtägige Ganztagstermine erscheinen an jedem Tag. Überschrift führt zu `/calendar`. Kalenderauswahl/-filter bleiben serverseitig unverändert.
- **Essen heute**: Alle Mahlzeiten des Tages in Kurzzeilen; die nächste (Regeln aus `app/meals/meal-times.ts`) hervorgehoben mit Rezeptbild, falls Norish eines liefert, sonst Mahlzeiten-Symbol. Nur dieses eine Bild wird geladen. Vergangene Mahlzeiten sind gedämpft. Ganzer Block führt zu `/meals`.
- **Müllabfuhr**: Eine Zeile („Papiertonne · Sonntag rausstellen · Abfuhr Montag · in 4 Tagen“). Am Rausstell- bzw. Abholtag ein hervorgehobener, flacher Hinweis mit Tonnen. Ohne Daten eine graue Zeile.

Höhen: Jeder Block ist so hoch wie sein Inhalt. Nur der Kalender darf schrumpfen und intern scrollen, aber nicht unter den nächsten Termin (Mindesthöhe 104 px, mit Ganztagszeile 140 px). Ein leerer Kalender braucht eine Zeile, Essen und Müll rücken nach. Kinderkarten und Spaltenbreite sind unverändert.

## Kinderseite · Platz

Zweispaltig erst ab 1200 px Fensterbreite (rechte Spalte 400 px). Darunter (1024×600) nutzen die Aufgaben die volle Breite, Punkte/Belohnungen folgen darunter; Belohnungen dort zweispaltig. Die Punktekarte entfällt einspaltig, weil der Profilkopf dieselben Punkte zeigt – außer sie trägt den Zusatz „Noch N Punkte heute möglich“ (Altsystem).

## Versionsanzeige

Elternbereich → System → Systemübersicht: „Version · Commit · Build“. `frontend/buildInfo.mjs` ermittelt die Werte beim Build:

- Version: `APP_VERSION`, sonst `frontend/package.json`.
- Commit: `GIT_COMMIT` bzw. `GITHUB_SHA`, sonst `git rev-parse HEAD` im Checkout. Lokale Änderungen an getrackten Dateien ergeben den Zusatz `-dirty`.
- Build: `BUILD_DATE`, sonst `SOURCE_DATE_EPOCH`, sonst Zeitpunkt des Builds.

GitHub Actions übergibt `GIT_COMMIT=${{ github.sha }}` als Build-Argument. Das Docker-Kontextverzeichnis enthält kein `.git`. Lokale Docker-Builds daher mit `--build-arg GIT_COMMIT=$(git rev-parse HEAD)`. Statische Builds im Checkout (wie RC4a) brauchen nichts weiter. Unbekannte Werte erscheinen als „unbekannt“, nie als erfundene Angabe.

## Prüfung

```sh
node_modules/.bin/tsc --noEmit -p frontend
(cd frontend && ../node_modules/.bin/vitest run)
(cd frontend && ../node_modules/.bin/next build)   # erzeugt public/sw.js neu, danach ggf. git checkout -- frontend/public/sw.js
# Layout: Frontend lokal starten, dann
CHROMIUM_PATH=… SCREENSHOT_DIR=/tmp/shots node frontend/tests/task-priority-layout.mjs
```

Das Layoutskript beantwortet alle `/api`-Aufrufe mit synthetischen Testdaten (realistisch: Termine heute/morgen, drei Mahlzeiten, Müllabfuhr morgen, vier Kinder in unterschiedlichem Stand; dazu ein leeres Szenario). Es prüft 1024×600, 1280×800, 1440×768, 1920×1080 sowie 50 % und 33 % Zoom: kein horizontales Scrollen, Gruppenreihenfolge auf der Kinderseite, genau eine Aufgabenliste, eingeklappte Gruppen, 56-px-Touchflächen, volle Aufgabenbreite unter 1200 px, keine abgelaufenen Aufgaben auf dem Dashboard, unveränderter Fortschritt („1 von 8“), keine Überlappung oder Abschneidung in der linken Spalte, Kinderkarten ≥ 150 px, Gruppenwechsel um 16:00 ohne Neuladen. Nur das Icon-Webfont vom CDN wird (wie im Betrieb) nachgeladen.

## Bekannter Fehler · mehrfache Aufgabenliste bei starkem Desktop-Zoom

Gemeldet: Auf der Kinderseite erschien bei stark reduziertem Browser-Zoom die vollständige Donetick-Aufgabenliste viermal, teils mit unterschiedlichem Ladezustand. Am Küchendisplay nicht beobachtet. Niedrige Priorität.

Befund 23.12.2026: Der Quellcode bindet `DonetickPilot daily` nur einmal ein (`app/user/[id]/page.tsx`). Mit dem Produktions-Build, blockiertem Service Worker und Testdaten ließ sich der Fehler bei emuliertem 50 %- und 33 %-Zoom nicht nachstellen. Das Layoutskript zählt dabei genau eine Liste. Emulierter Zoom über Viewport und Gerätefaktor entspricht nicht exakt dem Browser-Zoom. Die Ursache ist weiter ungeklärt. Mögliche Spur für eine spätere Untersuchung (nicht belegt): ein vom Service Worker ausgelieferter älterer Stand oder mehrfach gemountete Seiteninstanzen. Kein Workaround eingebaut. Runde 2: Auch mit dem erweiterten Skript (Gruppenreihenfolge, Zählung je Ansicht) bei 50 %/33 % keine Mehrfachanzeige; keine neue Erkenntnis zur Ursache.

## Grenzen

- Die Nachhol-Liste ist im Frontend gespiegelt. Bei Änderungen im Backend schlägt der Vergleichstest fehl.
- Die Gruppe „Geschafft“ zählt auch Aufgaben, die auf Eltern warten. Sie sind getrennt markiert.
- Kalender, Essen und Müll rechnen mit der Gerätezeitzone (am Küchendisplay Berlin), die Aufgaben fest mit `Europe/Berlin`.
- Das Dashboard zeigt abgelaufene Aufgaben nicht an; Eltern sehen sie auf der jeweiligen Kinderseite unter „Zeit vorbei“.
- Ohne NFC-Freigabe stammen die Daten aus dem Board. Blockierte Aufgaben erkennt erst der NFC-Bericht.
