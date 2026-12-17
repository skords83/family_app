# Phase 2 · Erledigungen und Punkte

## Parallelbetrieb

Im Elternbereich unter Donetick auf „Heutigen Verlauf prüfen“ klicken. Die Vorschau zeigt abgeschlossene, eingereichte und abgelehnte Aufgaben je zugeordnetem Kind. Die Punkte beschreiben den heutigen Donetick-Verlauf. Das Guthaben der Familien-App und deren eigene Erledigungen bleiben davon unabhängig. Wenn Kinder nur die bisherige App nutzen, ist eine leere Vorschau normal.

Der geschützte GET-Endpunkt /api/donetick/history-preview benötigt die vorhandenen Leserechte. Er liest Mitglieder, aktive Aufgaben und /api/v1/chores/history?members=true&limit=8. Donetick filtert nach Änderungszeit, die Anzeige nach Ausführungsdatum in Europe/Berlin. Bei späterer Freigabe gehört die Erledigung weiterhin zum ursprünglichen Tag. Unklare Zeitangaben können auch von früheren Tagen stammen. Ein fehlgeschlagener Abruf zeigt einen Fehler und keinen vermeintlich leeren Kontostand. Keine Notizen oder Ereignislisten an den Browser senden.

## Begrenzter Schreibtest

Standardmäßig bleibt der Test ausgeschaltet. Der bisherige Vergleich und die Vorschau benötigen weiterhin nur den Leseschlüssel. Die Schaltflächen für den Schreibtest erscheinen erst bei aktivierter Integration und zwei zusätzlich gesetzten Backend-Variablen.

- DONETICK_TEST_IDS enthält ausschließlich die numerischen IDs eigens angelegter Testaufgaben, durch Kommas ohne Leerzeichen getrennt. Die Liste ist die einzige Auswahlgrenze. Nur Aufgaben mit null Punkten und ohne Auswirkungen auf Rotationen im Alltag wählen. Die Testaktionen ändern Donetick wirklich.
- DONETICK_WRITE_TOKEN ist ein separater Schlüssel desselben berechtigten Elternkontos mit chores:execute und chores:approve. Den vorhandenen DONETICK_API_TOKEN für Lesezugriffe behalten. Schlüssel ausschließlich im Backend verwalten.
- Ein Elternteil koppelt den angemeldeten Wandbildschirm unter Einstellungen → Donetick. Unterstützt wird ein Bildschirm mit einem Backend-Prozess. Eine neue Kopplung ersetzt die alte. Nach Neustart, Logout oder neuer Anmeldung erneut koppeln.
- Der Leser muss /api/auth/nfc-login mit X-Device-Key bedienen. Die normale NFC-Geste über /api/auth/nfc erteilt keine Schreibrechte. Das Kind erhält ab Scan höchstens 30 Sekunden Zugriff auf die eigenen Testaufgaben. Profilwechsel, Verlassen des Profils oder ein neuer bestätigter Scan beenden die bisherige Freigabe. Der Browser übermittelt keine verbindliche Kinderidentität.
- Bei einer heute fälligen Testaufgabe mit Elternprüfung im Kinderprofil „Erledigt“ wählen. Im Elternbereich neu laden, zurückgeben, erneut scannen und einreichen, danach bestätigen. Den Verlauf und die nächste Fälligkeit in Donetick kontrollieren. Für den Test keine echte Pflichtaufgabe mit dem alten System doppelt erledigen.
- Beim ersten autorisierten Abruf im Testbetrieb legt PostgreSQL die Tabelle donetick_pilot_requests an. Pro Ursprung, Aufgabe und Versionsnummer wird höchstens eine unklare oder angenommene Übermittlung zugelassen. Bei „Übermittlung prüfen“ zuerst direkt in Donetick kontrollieren. Bei unveränderter Version und unklarem Ausgang bleibt die Aufgabe gesperrt. Keine automatische Wiederholung. Eine neue Version wird beim nächsten Laden sichtbar.
- Zum Beenden beide Testvariablen leeren und den Backend-Container neu erstellen. Änderungen in Donetick bleiben erhalten. Die Testfunktion führt keine Buchungen in point_events aus.

## Vorbereitungen für die spätere Umstellung

- catchUp berechnet nach Ausfällen die benötigte Anzahl Tage ab dem letzten vollständigen Abgleich mit zwei Tagen Überlappung. Unklare Fälle verhindern das Vorrücken des Zeitstempels. Der Dienst ist noch nicht an einen Zeitplan angeschlossen. Vor Start die Vollständigkeit des Kreisverlaufs gegen die installierte Version prüfen.
- creditHistory nutzt nur Status 1, completedBy und historische Punkte nach einem expliziten Stichtag. Fehlende Punkte einer Null-Punkte-Aufgabe lösen keine Gutschrift aus. Konflikte bei positivem Betrag oder Erlediger zur Prüfung zurückgeben. Jede positive Buchung hat einen eindeutigen Bezug aus stabiler Instanzkennung, Aufgaben-ID und Verlaufs-ID. Die SQL-Datei backend/sql/donetick-cutover.sql wird nicht automatisch ausgeführt.
- Vor der Umstellung zuerst Sicherung und Wiederherstellung testen, offene Altaufgaben prüfen, alte Buchungswege und Aufgabenerzeugung sperren. Danach Migration, Stichtag und Instanzkennung festlegen. Den periodischen Abgleich erst nach erfolgreicher Abnahme einschalten. Das Acht-Tage-Fenster der Vorschau ist dafür ungeeignet. Korrekturen und gelöschte Ereignisse gesondert klären. Keine automatische Umrechnung von Altguthaben.
- Erledigung, Ablehnung, erneutes Einreichen und Freigabe an isolierten Testaufgaben mit passender Donetick-Version prüfen. Bei unklarer Antwort erst den Verlauf lesen. Keine automatische Wiederholung von Schreibzugriffen.

## Lokale Tests

Nach dem Backend-Build im Projektverzeichnis ausführen. Für den optionalen PostgreSQL-Test PGlite nur lokal installieren.

```sh
npm install --no-save --package-lock=false @electric-sql/pglite@0.6.3
TEST_PGLITE=1 node --test backend/test/donetick*.cjs
```
