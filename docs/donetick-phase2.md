# Phase 2 · Erledigungen und Punkte

## Parallelbetrieb

Im Elternbereich unter Donetick auf „Heutigen Verlauf prüfen“ klicken. Die Vorschau zeigt abgeschlossene, eingereichte und abgelehnte Aufgaben je zugeordnetem Kind. Die Punkte beschreiben den heutigen Donetick-Verlauf. Das Guthaben der Familien-App und deren eigene Erledigungen bleiben davon unabhängig. Wenn Kinder nur die bisherige App nutzen, ist eine leere Vorschau normal.

Der geschützte GET-Endpunkt /api/donetick/history-preview benötigt die vorhandenen Leserechte. Er liest Mitglieder, aktive Aufgaben und /api/v1/chores/history?members=true&limit=8. Donetick filtert nach Änderungszeit, die Anzeige nach Ausführungsdatum in Europe/Berlin. Bei späterer Freigabe gehört die Erledigung weiterhin zum ursprünglichen Tag. Unklare Zeitangaben können auch von früheren Tagen stammen. Ein fehlgeschlagener Abruf zeigt einen Fehler und keinen vermeintlich leeren Kontostand. Keine Notizen oder Ereignislisten an den Browser senden.

## Vorbereitete Funktionen ohne produktiven Aufrufer

- planAction bereitet do, approve und reject mit der angezeigten Versionsnummer vor. Keine HTTP-Schreibroute. Die bestehende NFC-Anmeldung bleibt unverändert. Vor Anschluss die Identität des aktiven Kindes auf dem gemeinsam genutzten Gerät serverseitig nachweisen. Eine vom Browser gesendete Nutzer-ID oder ein allgemeines Gerätetoken reicht nicht.
- creditHistory nutzt nur Status 1, completedBy und historische Punkte nach einem expliziten Stichtag. Fehlende Punkte einer Null-Punkte-Aufgabe lösen keine Gutschrift aus. Konflikte bei positivem Betrag oder Erlediger zur Prüfung zurückgeben. Jede positive Buchung hat einen eindeutigen Bezug aus stabiler Instanzkennung, Aufgaben-ID und Verlaufs-ID. Die SQL-Datei backend/sql/donetick-cutover.sql wird nicht automatisch ausgeführt.
- Vor der Umstellung zuerst Sicherung und Wiederherstellung testen, offene Altaufgaben prüfen, alte Buchungswege und Aufgabenerzeugung sperren. Danach Migration, Stichtag und Instanzkennung festlegen. Den Abgleich mit dauerhaftem Fortschritt und Nachholen nach Ausfällen implementieren. Das Acht-Tage-Fenster der Vorschau ist dafür ungeeignet. Korrekturen und gelöschte Ereignisse gesondert klären. Keine automatische Umrechnung von Altguthaben.
- Erledigung, Ablehnung, erneutes Einreichen und Freigabe an isolierten Testaufgaben mit passender Donetick-Version prüfen. Bei unklarer Antwort erst den Verlauf lesen. Keine automatische Wiederholung von Schreibzugriffen.

## Lokale Tests

Nach dem Backend-Build im Projektverzeichnis ausführen. Für den optionalen PostgreSQL-Test PGlite nur lokal installieren.

```sh
npm install --no-save --package-lock=false @electric-sql/pglite@0.6.3
TEST_PGLITE=1 node --test backend/test/donetick*.cjs
```
