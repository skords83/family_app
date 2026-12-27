# Persönliche Sparziele, Belohnungen und NFC-Profilwechsel

## Variante A

- Ein persönliches Ziel pro Kind: Titel, optional Details und vorhandenes Piktogramm. Ein Kind kann einen Wunsch vorschlagen, die Eltern setzen den Preis fest und bestätigen das Ziel. Eltern können auch direkt ein Ziel anlegen.
- Der Fortschritt zeigt das frei verfügbare Guthaben bis maximal zum Zielbetrag. Es werden beim Sparen keine Punkte reserviert oder abgebucht. Andere Einlösungen reduzieren den Fortschritt entsprechend.
- Erst eine ausdrückliche Einlöseanfrage bei ausreichendem Guthaben reserviert den Gesamtpreis. Die Eltern bestätigen bzw. lehnen über die bestehende Wunschverwaltung ab; dabei gelten die vorhandenen Buchungs-, Freigabe- und Rückerstattungsregeln.
- Persönliche Ziele sind außerhalb des Elternbereichs nur für das zugehörige Kind sichtbar. Kino und gemeinschaftliche Ziele bleiben unverändert; das bestehende JSON-Wunschmodell wird erweitert, ohne Schemaänderung.
- Die Seite /rewards ist eine lesende Übersicht des vorhandenen Katalogs, keine neue Einlösestelle. Bei deaktiviertem Donetick-Shop werden die Grundpreise des Legacy-Katalogs angezeigt.

## NFC

Ein gültiger Scan einer anderen Kinderfigur ersetzt direkt das offene Kinderprofil. Die vorhandene serverseitige NFC-Berechtigung bleibt Voraussetzung; ein Elternscan wechselt das Profil nicht. Ein Scan derselben Figur verlängert die Aktivität. Firmware und Leserkommunikation bleiben unverändert.

## Prüfung und Freigabe

- Backend: `TEST_PGLITE=1 node --test test/donetick-shop.test.cjs` (nach Shared-/Backend-Build).
- Frontend: `npm test`, TypeScript und isolierter Browsercheck: `PREVIEW_TEST=rewards node tests/render-dashboard-preview.mjs` (optional CHROMIUM_PATH).
- Statischer Export: siehe `frontend/tests/static-smoke.cjs`.
- Nach Freigabe und Deployment: echte Figuren abwechselnd auflegen, Profilzuordnung und Timeouts prüfen; Ziel anlegen und Fortschritt prüfen. Keine echten Buchungen allein für den Rauchtest erforderlich.
