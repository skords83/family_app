# Schulstatus und Stundenplan

Im Elternbereich unter **Nutzer → Schulstatus** kann jedes Kind einzeln
konfiguriert werden:

- **Noch kein Schulkind:** keine Stundenplan-Auswahl.
- **Einschulung geplant:** optional ein genaues Datum. Bis dahin verborgen,
  ohne Datum dauerhaft verborgen, bis es ergänzt wird.
- **Schulkind:** Stundenplan sofort verfügbar, auch wenn noch kein Plan existiert.

Der Tag des Schulbeginns wird in Europe/Berlin ausgewertet. Das Stundenplan-UI
prüft die Auswahl beim Öffnen, bei Fensterfokus und einmal pro Minute außerhalb
des Bearbeitungsmodus. Die Profil-Navigation bleibt unabhängig vom Stundenplan.

Vorhandene Nutzer ohne Schulstatus bleiben kompatibel sichtbar. Neue Kinder
erhalten atomar den Status „Noch kein Schulkind“. Keine Daten und kein Name
werden bei der Einführung automatisch geändert; insbesondere der noch nicht
bekannte Einschulungstermin im Sommer 2028 wird nicht erfunden. Ein Elternteil
kann den Status nach Deployment einmalig einstellen.

Die Konfiguration liegt dauerhaft in PostgreSQL in der bestehenden
`widget_cache`-Tabelle, Namespace `school-profile:v1:<user-id>`. Diese
Einträge sind keine ablaufenden oder neu berechenbaren Widget-Caches und
müssen bei Sicherungen erhalten bleiben. Sie werden bei Nutzerlöschung
bereinigt; eine Schemaänderung ist nicht erforderlich. Lesen des genauen
Status und Schreiben sind elterngeschützt; die öffentliche Nutzer-API
liefert nur `is_schoolchild`. Keine Änderung an Stundenplandaten, Punkten,
Aufgaben, Donetick, NFC, Heizung oder Deployment-Konfiguration.
