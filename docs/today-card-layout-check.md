# Heute-Karte: Höhenverteilung und Browserprüfung

Die Heute-Karte misst ihren verfügbaren Inhaltsbereich mit ResizeObserver neu,
auch bei Größenänderungen. Zuerst werden alle Überschriften, vollständigen Namen,
Portions-/Kalorienangaben und kompakten Mahlzeiten berücksichtigt. Die verbleibende
Höhe wird gleichmäßig auf die hervorgehobenen Rezeptbilder verteilt, maximal im
bisherigen 16:9-Format. Unter 80 px Bildhöhe werden zunächst Abstände reduziert;
reicht das nicht, erscheinen eigene 48-px-Bilder (bei weiterem Platzmangel 40 px) links neben den vollständigen
Namen. Die Schriftgrößen und Mahlzeitenreihenfolge bleiben erhalten. Außerhalb
der geprüften Größen bleibt echtes Scrollen als Zugänglichkeitsfallback möglich.
Die übrigen Tageskarten und das Seitengitter sind unverändert.

## Reproduzieren

- `npm run dev:frontend`
- Einmalig `npx playwright install chromium`
- `node frontend/tests/meals-layout.mjs`
- Optional: `CHROMIUM_PATH` für eine vorhandene Chromium-Binärdatei und
  `SCREENSHOT_DIR` zum Speichern von Screenshots setzen.

## Geprüft am 12.12.2026

Chromium, Browser-Innenmaße in CSS-Pixeln:
1536×864, 1440×768, 1600×900, 1280×640, 1024×600 und 1024×560.
1536×864 ist im bestehenden globals.css als Kiosk-Größe dokumentiert, aber keine
aktuell am Gerät gemessene Größe. Keine Maße wurden aus einem Foto abgeleitet.

An jeder Größe: nur Abendessen mit Ofenkartoffeln und Souvlaki; Frühstück klein,
Crêpes hervorgehoben und beide Abendgerichte darunter; zusätzlicher langer Titel;
drei Gerichte in einer Mahlzeit; einzelnes Gericht. Browser-Assertions prüfen
vollständige Eintragsgrenzen, geladene eigene Bilder, Reihenfolge, Hervorhebung
und fehlenden vertikalen/horizontalen Überlauf von Karte, main, body und html.
Bei 1024×560 wird auch für zwei lange Einträge die kompakte Darstellung geprüft.

Die API-Daten und unterschiedlichen Rezeptbilder sind lokale Testfixtures,
keine abgerufenen Produktionsdaten oder Originalfotos. Die Prüfung am echten
Wandbildschirm mit seinen aktuellen Browser-Innenmaßen und Originalfotos bleibt
offen. Zusätzlich bestehen die 20 vorhandenen Vitest-Tests und TypeScript.

Kein Deployment: Der Commit verwendet `[skip ci]`, weil der bestehende
main-Push-Workflow andernfalls automatisch auf dem Server deployt.
