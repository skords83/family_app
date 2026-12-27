# Stundenplan: Diagnose und Wiederherstellung

Die bisherige Bearbeitung war in leeren Zellen nur per Hover sichtbar. Seit 0300810 erfordern Schreibzugriffe den Eltern-PIN. Fehler beim Abruf und Speichern wurden nicht zuverlässig angezeigt; die frühere Browser-Migration markierte sich bereits vor bestätigter Speicherung als erledigt. Das sind nachgewiesene Codeprobleme, kein Nachweis eines konkreten Datenverlusts.

## Prüfung vor Neueingabe (nur lesend)

Auf einer autorisierten PostgreSQL-Verbindung prüfen, ohne Daten zu ändern:

```sql
BEGIN READ ONLY;
SELECT u.name, t.user_id IS NOT NULL AS has_row,
       CASE WHEN jsonb_typeof(t.data) = 'object'
         THEN (SELECT count(*) FROM jsonb_object_keys(t.data)) END AS slots,
       t.updated_at
FROM users u LEFT JOIN timetables t ON t.user_id = u.id
WHERE u.role = 'child'
ORDER BY u.name;
ROLLBACK;
```

Auch die ursprünglichen Geräte/Browser prüfen: Local Storage für die ursprüngliche App-Origin, Schlüssel `family_timetables`, `family_subject_colors`, `family_timetables_migrated_v2`. Keine Browserdaten löschen. Bei fehlenden DB-Daten zuerst vorhandene Backups in einer isolierten Datenbank untersuchen. Nicht direkt eine Produktionssicherung zurückspielen.

Die neue Oberfläche bietet eine explizite Eltern-PIN-geschützte Wiederherstellung für eine valide alte 8-Slot-Kopie, wenn die passende Benutzer-ID auf dem Server keine Zeile besitzt. Der Server verhindert per atomarem INSERT ON CONFLICT DO NOTHING auch zwischenzeitliche Überschreibungen. Bereits vorhandene (auch leere) Zeilen, nicht passende IDs, ungültige Daten oder abweichende Formate müssen separat geprüft werden. Keine automatische Löschung lokaler Kopien. Die alte globale Fachfarbenliste wird nicht blind importiert; die in den Einträgen gespeicherten Farben bleiben erhalten.

## Schulbeginn – noch offene Produktentscheidung

Sophine wird voraussichtlich im Sommer 2028 eingeschult. Bis dahin braucht sie keinen Stundenplan. Kein hartcodierter Name, keine Altersautomatik. Vorschlag: pro Kind in den Eltern-Einstellungen ein optionales tatsächliches Schuleintrittsdatum und eine explizite Aktivierung/Deaktivierung der Stundenplan-Anzeige (z.B. Vorbereitung vor Schuleintritt). Die Anzeige darf bestehende Stundenpläne beim Deaktivieren nicht löschen. Datum, Semantik für unbekannte Werte sowie bestehende Profile vor einer Datenmodelländerung abstimmen. Bis dahin wird die bestehende Kinderauswahl nicht verändert.
