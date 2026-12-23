# Visuelle Aufgabenpriorisierung · Kinderseite und Dashboard

Stand 23.12.2026 · Branch `feature/ux-task-prioritization`, aufgesetzt auf RC4a (`3dfeb4cc`, enthält Heizung 2A und 2B). Nur Darstellung: Donetick-API, NFC, Punkte, Elternbestätigung, Kino, Heizung, Ferienmodus und Node-RED sind unverändert.

## Gruppen

`frontend/components/taskGroups.ts` ordnet jede offene Aufgabe genau einer Gruppe zu. Grundlage sind Berliner Datum und Uhrzeit (`Europe/Berlin`).

| Reihenfolge der Prüfung | Gruppe | Anzeige Kinderseite |
|---|---|---|
| erledigt | Geschafft | grüne Liste mit Punkten |
| wartet auf Elternbestätigung | Geschafft | Sanduhr + „Wartet auf Eltern“ |
| blockiert (Übermittlung unklar) | Jetzt erledigen | „Eltern fragen“, nie ausgeblendet |
| früherer Tag, Titel auf der Nachhol-Liste | Noch nachholen | „Nachholen · von gestern“ |
| früherer Tag, sonst | Noch nachholen | Uhr + „Zeit vorbei“, „Nicht mehr möglich“ |
| heute, nach `due` | Noch nachholen | Uhr + „Zeit vorbei“ |
| heute, vor `start` | Kommt später | eingeklappt, Anzahl und „ab HH:MM“ |
| sonst (auch ohne Zeitfenster) | Jetzt erledigen | volle Karte |

Die Nachhol-Liste spiegelt `backend/src/lib/donetickActions.ts`. Ein Test vergleicht beide Listen. Der Server verlangt auch beim Nachholen, dass die heutige Startzeit erreicht ist. Die Karte zeigt dann „Ab HH:MM“.

Zeitliche Einordnung und Aktionsberechtigung sind getrennt. Den Erledigt-Knopf gibt es weiterhin nur bei gültiger NFC-Freigabe und `available` vom Server. Ohne Freigabe zeigt eine aktuelle Aufgabe „Figur auflegen“. Gibt der Server eine Aufgabe trotz abgelaufener lokaler Zeit frei, entscheidet der Server.

## Aktualisierung

`useBerlinClock` rendert direkt nach jeder Minutengrenze neu und zusätzlich bei Rückkehr in den sichtbaren Tab. Damit wechseln Aufgaben beim Beginn oder Ablauf eines Zeitfensters und beim Tageswechsel ohne Neuladen die Gruppe. Abschluss, Elternbestätigung, Rückgabe und NFC-Scan laufen über die bestehenden Abrufe (SSE-Ereignis, 8 s mit Freigabe, Board alle 20 s). Liegt das lokale Datum nach dem des letzten Berichts, gilt das lokale Datum.

## Dashboard

`frontend/components/DashboardTaskList.tsx` (aus `app/page.tsx` ausgelagert) zeigt je Kind zuerst Jetzt, Nachholen, Wartet auf Eltern und Abgelaufen bzw. Verpasst. Spätere Aufgaben werden zu einer Zeile „Später · N Aufgaben · ab HH:MM“ zusammengefasst. Gibt es nichts anderes, erscheinen sie einzeln mit Schloss. Platzberechnung und „+ N weitere“ bleiben erhalten.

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

Das Layoutskript beantwortet alle `/api`-Aufrufe mit Testdaten. Es prüft Küchendisplay (1280×800, 1024×600), Desktop (1920×1080, 1440×768) und 50 % bzw. 33 % Zoom, jeweils ohne horizontales Scrollen, mit genau einer Aufgabenliste und jeder Gruppe genau einmal. Dazu kommen Ein- und Ausklappen, 56-px-Touchfläche und der Gruppenwechsel um 16:00 ohne Neuladen.

## Bekannter Fehler · mehrfache Aufgabenliste bei starkem Desktop-Zoom

Gemeldet: Auf der Kinderseite erschien bei stark reduziertem Browser-Zoom die vollständige Donetick-Aufgabenliste viermal, teils mit unterschiedlichem Ladezustand. Am Küchendisplay nicht beobachtet. Niedrige Priorität.

Befund 23.12.2026: Der Quellcode bindet `DonetickPilot daily` nur einmal ein (`app/user/[id]/page.tsx`). Mit dem Produktions-Build, blockiertem Service Worker und Testdaten ließ sich der Fehler bei emuliertem 50 %- und 33 %-Zoom nicht nachstellen. Das Layoutskript zählt dabei genau eine Liste. Emulierter Zoom über Viewport und Gerätefaktor entspricht nicht exakt dem Browser-Zoom. Die Ursache ist weiter ungeklärt. Mögliche Spur für eine spätere Untersuchung (nicht belegt): ein vom Service Worker ausgelieferter älterer Stand oder mehrfach gemountete Seiteninstanzen. Kein Workaround eingebaut.

## Grenzen

- Die Nachhol-Liste ist im Frontend gespiegelt. Bei Änderungen im Backend schlägt der Vergleichstest fehl.
- Die Gruppe „Geschafft“ zählt auch Aufgaben, die auf Eltern warten. Sie sind getrennt markiert.
- Ohne NFC-Freigabe stammen die Daten aus dem Board. Blockierte Aufgaben erkennt erst der NFC-Bericht.
