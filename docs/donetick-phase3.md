# Tageswechsel und Wandbildschirm

Im Elternbereich unter Donetick startet der Tageswechsel in der Vorschau. Die Liste zeigt überfällige Termine und die erwartete nächste Zuständigkeit. „Tageswechsel aktivieren und nachholen“ gibt die aktuell passenden Aufgaben-IDs frei und überspringt verpasste Termine sofort in Donetick. Ausschalten stoppt weitere Durchläufe. Bereits übersprungene Termine bleiben im Verlauf. Für neu hinzugekommene Aufgaben die Freigabe ausschalten, Vorschau prüfen und erneut aktivieren.

Der Dienst prüft beim Start und ab 00:01 Uhr alle 15 Minuten in Europe/Berlin. Er benötigt den vorhandenen Schreibschlüssel mit chores:execute. Die Test-ID-Liste betrifft weiterhin nur den Pilotbetrieb. Die Familien-App führt ihre bisherige Aufgabenverwaltung und Punktestände unverändert weiter.

- Verpasste punktfreie Routinen wie Bett richten, Zähneputzen, Zahnspange, Windel ausziehen und Schmutzwäsche wegpacken wechseln zum nächsten Tag.
- Brotdose, Hausaufgaben und Schulranzen folgen den Wochentagen in Donetick. Ferien werden nicht gesondert erkannt.
- Beim täglichen Geschirrspüler rotiert Donetick pro übersprungenem Termin einmal weiter.
- Offene Elternprüfungen, laufende Aufgaben und andere Aufgaben wie Zimmer aufräumen, Betten beziehen, Instrumente und Müll bleiben offen.

Bei mehr als 31 nachzuholenden Terminen je Aufgabe muss der Verlauf manuell geprüft werden. Unklare Antworten nach einem Schreibversuch sperren den erneuten Versand derselben Version. Bei einem Hinweis den Tageswechsel ausschalten, Verlauf und nächsten Termin in Donetick prüfen und bei Bedarf dort korrigieren. Vor erneutem Einschalten die Vorschau kontrollieren.

## Kopplung

Am Wandbildschirm im Elternbereich einmal „Dieses Gerät als Wandbildschirm koppeln“ wählen. Es gibt eine aktive Kopplung. Der Server speichert nur Prüfsummen der Kopplungs- und Sitzungswerte. Ein Neustart erhält die Kopplung bei gültigen Cookies. Die kurzzeitige Freigabe durch die NFC-Figur endet beim Neustart. Bei Abmeldung, abgelaufener Sitzung, gelöschten Cookies, Gerätewechsel oder gelöster Kopplung erneut koppeln. Der Betrieb ist für eine Backend-Instanz vorgesehen.
