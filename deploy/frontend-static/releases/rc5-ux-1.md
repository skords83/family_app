# rc5-ux-1

- Vorher produktiv: `localhost/family-frontend-static:rc4a-1` (Rollback-Ziel)
- UX-Stand: Aufgabenpriorisierung Runde 1 (`2d09cda7`) und Runde 2 (`cfcf0cff`), visuell abgenommen
- Technische Basis: RC4a-Statikarchitektur, jetzt versioniert (`7eb3ddee` und folgende Commits).
  Next 16.5.3, React 19.3.1, statischer Export, Profile unter `/user?id=`. `server.cjs` ist byte-identisch zu `rc4a-1`.
- Backend: unverändert seit RC4a (`3dfeb4cc`). Das Frontend ruft dieselben 42 API-Pfade auf wie `rc4a-1`.
- Heizungssteuerung: bleibt gesperrt. Der Heizungscode ist unverändert gegenüber RC4a.

## Visueller Vergleich

Die Abnahme lief unter Next 14. Vergleichsscreenshots bei 1024×600 und 1280×800 (`nachweis/vergleich/`,
links Runde 2, Mitte rc5-ux-1, rechts Abweichungen in Rot) zeigen identische Seitenhöhen und Positionen.
Abweichungen gibt es nur bei der Glyphen-Darstellung halbfetter Schrift und bei den Webfont-Icons (0,6–1,7 % der Pixel, Werte in `nachweis/vergleich/abweichungen.txt`), keine Layoutverschiebung.
Nach dem Wechsel trotzdem einmal am Küchendisplay ansehen.

## Rollback

In Dockhand die Zeile auf `image: localhost/family-frontend-static:rc4a-1` zurücksetzen, speichern und ausrollen.
Danach den Service Worker auf den Endgeräten aktualisieren. Daten- oder Schemaschritte sind nicht nötig.
