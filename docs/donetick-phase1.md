# Donetick im Elternbereich vergleichen

Phase 1 ist standardmäßig abgeschaltet. Die Familien-App bleibt für die Kinder und alle bisherigen Buchungen zuständig. Der Vergleich ruft ausschließlich Mitglieder und aktive Aufgaben ab. Er erzeugt keine Aufgaben, Abschlüsse oder Punkte und verändert kein Datenbankschema.

## Inbetriebnahme

1. Den Branch für Backend und Frontend gemeinsam bauen. Die Compose-Datei referenziert weiterhin die bisherigen Images. Das Auschecken des Branches allein aktualisiert diese Images nicht. Für einen isolierten Probelauf eigene Image-Tags verwenden. Vor einem produktiven Wechsel Datenbank sichern und Wiederherstellung prüfen.
2. Einen eigenen Donetick-Token für das Elternkonto mit Leserechten für Aufgaben und Kreis anlegen. Falls die Version einzelne Berechtigungen anbietet, reichen chores:read und circle:read. Prüfen, ob das Konto auch alle privaten Kinderaufgaben sehen darf. Token ausschließlich im Backend hinterlegen. Der OAuth-Proxy von ChatGPT wird dafür nicht benötigt.
3. Im bestehenden Stack die Umgebungsvariablen beim Dienst backend wie in docker-compose.yml weiterreichen. In Dockhand zunächst die folgenden Werte setzen und das Backend neu erstellen.

```dotenv
DONETICK_ENABLED=true
DONETICK_URL=https://donetick.skords.de
DONETICK_API_TOKEN=
DONETICK_USER_MAP=
```

Der leere Token ist ein Platzhalter. Als Alternative funktioniert http://donetick-app:2021 nur auf einem geeigneten gemeinsamen Docker-Netz. Keine Pfade oder Zugangsdaten an die Adresse anhängen.

4. Unter **Einstellungen → Donetick → Zuordnung für Dockhand** die Vorschläge prüfen. Eindeutige Namensgleichheit ergibt nur einen Vorschlag. Bei abweichenden Namen die angezeigten IDs verwenden. Das Format lautet je Paar Donetick-ID=Familien-UUID, mehrere Paare werden durch ein Komma getrennt. Nur Kinder zuordnen. Doppelte oder ungültige Zuordnungen werden abgewiesen. Erst nach Eintragen der geprüften Liste in DONETICK_USER_MAP und Neuerstellen des Backends ist der Vergleich pro Kind aktiv. Kein Token gehört in dieses Feld.
5. Für die Abnahme alle aktiven Aufgaben, Kontrollpflichten und die nächste Rotation prüfen. Morgendliches und abendliches Zähneputzen werden nach Fälligkeit getrennt. Zimmermüll und Geschirrspüler haben je einen Alias für die bisherigen Titel. Die Namen dienen nur zum Vergleichen. Eine manuelle Umbenennung kann als zwei einseitige Einträge erscheinen.

## Betrieb und Grenzen

- Der Eltern-Endpunkt GET /api/donetick/comparison ist über die bestehende Elternanmeldung geschützt. Die normale Geräteanmeldung genügt nicht. Keine Daten werden an das gemeinsame Dashboard oder den Ereignisstrom gesendet.
- Beim Start und alle 15 Minuten lädt der Server GET /api/v1/circles/members und GET /api/v1/chores/. Beide Antworten müssen gemeinsam gültig sein. Die Kopie bleibt nur im Arbeitsspeicher. Aktualisieren ruft sie bei Bedarf erneut ab, höchstens einmal in zehn Sekunden. Die Anzeige nennt den Zeitpunkt. Nach einem Ausfall wird der letzte vollständige Stand als veraltet ausgewiesen. Beim Neustart ohne Verbindung gibt es keinen alten Stand.
- Die lokale Seite des Vergleichs liest die heute bereits erzeugten Instanzen und die Kinder per SELECT. Sie triggert keine Erstellung. Der bestehende Aufgabengenerator und bisherige Buchungswege laufen unabhängig weiter. Zur Kontrolle vor dem ersten täglichen Abgleich die normale Aufgabenansicht laden, falls die Tagesinstanzen noch fehlen.
- Verglichen werden die für den Berliner Kalendertag offenen Aufgaben einschließlich Elternprüfung. Die Gesamtübersicht enthält auch spätere und überfällige Einträge. Nur der nächste von Donetick gemeldete Termin zählt. Es gibt keine nachträgliche Rekonstruktion abgeschlossener Aufgaben. Im reinen Lesebetrieb können die beiden Seiten nach dem Abhaken auseinanderlaufen. Keine Erledigungen allein für einen Test in der produktiven Instanz erzeugen.
- Beginn wird aus der bisherigen Beschreibung im Format „Ab 06:00 Uhr.“ erkannt. Kein anderer Freitext wird angezeigt. Keine Freischaltung oder Blockade in Phase 1. Aufgaben ohne Uhrzeit können in Donetick als 23:59 erscheinen.
- Mindestens sieben Tage vor der Umstellung täglich die Abweichungen prüfen und festhalten, einschließlich eines Sonntags mit Schulranzen. Zusätzlich die 14-tägige Bettwäsche, Sommerzeit, zurückgewiesene Aufgaben und den Tageswechsel prüfen. Unterschiede durch bewusst geänderte Punkte und Termine sind zu erwarten. Der Vergleich führt kein dauerhaftes personenbezogenes Protokoll.
- Zum Abschalten DONETICK_ENABLED=false setzen und den Backend-Container neu erstellen. Bei endgültigem Rückbau Token widerrufen. Kein Zurückspielen von Punktedaten erforderlich.

## Beschlossene Umrechnung für eine spätere Phase

Zehn bisherige Punkte ergeben einen neuen Punkt. 900 werden zu 90. Die Umrechnung erfolgt erst beim vereinbarten Wechsel und nie beim Start oder Synchronisieren. Vorher alte offene Einlösungen auflösen, verbindliche Salden sichern und pro Kind eine Vorschau erstellen. Bei Restpunkten die Rundung vorab klären. Historische Buchungen erhalten und die Differenz genau einmal als nachvollziehbare Umstellungsbuchung erfassen. Wiederholungen mit derselben Umstellungs-ID dürfen nichts erneut verändern. Donetick-Guthaben nicht zusätzlich addieren.

## Entwicklung

Nach Installation der Workspace-Abhängigkeiten im Repository ausführen.

```sh
npm run --workspace=shared build
npm run --workspace=backend build
node --test backend/test/donetick.test.cjs
npx tsc --noEmit -p frontend
```

Die Tests laufen mit synthetischen Konten, simulierten Donetick-Antworten und einer lokalen HTTP-Instanz. Sie benötigen weder einen echten Token noch eine produktive Datenbank.
