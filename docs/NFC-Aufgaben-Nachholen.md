# NFC-Aufgabenfreigabe und Nachholanzeige

31.12.2026: Profilwechsel und Belohnungen funktionierten laut Rückmeldung,
die Aufgabenfreigabe im geöffneten Profil jedoch nicht. Außerdem wurde eine
wiederholte Nachholanzeige gemeldet.

Gefundene Schwachstellen:
- Aufgabenabruf nutzte crypto.randomUUID() für einen Cachebuster, obwohl dieser
  keine Sicherheitsfunktion hat. In Browsern ohne diese API kam gar kein GET
  zustande. Belohnungen nutzen diese API nicht.
- Ein erneuter Scan konnte auf einen laufenden älteren Leseabruf warten; ein
  alter Abruf durfte den neuen Zustand beeinflussen. Neu: Leseabrufe werden
  beim erneuten Scan abgelöst, verspätete Antworten verworfen. Ein laufender
  Schreibvorgang wird dagegen niemals abgebrochen/replayed.
- Fehlende Serverfreigabe bzw. deaktivierter Aufgabenmodus wird ausdrücklich
  angezeigt. Die Aufgabenkarte ist nur bei gültigem Server-Grant und
  verfügbarer Aufgabe freigegeben. Kein neuer NFC-Vertrauenspfad.
- Gleichnamige Nachholtermine werden pro Kinderansicht als eine Gruppe
  angezeigt, weitere echte Termine bewusst aufklappbar. Gleiche ID zählt
  einmal. Das Dashboard unterscheidet Aufgabenanzahl und ggf. Terminanzahl.

Die ausschließlich lesende Prüfung der aktuellen Donetick-Liste ergab keine
gleichnamigen überfälligen Aufgaben pro Kind. Daher ist die tatsächliche
Ursache der Wiederholungsanzeige auf dem Küchenbildschirm noch nicht belegt.
Es werden weder Datensätze gelöscht noch Termine automatisch abgehakt oder
Punkte geändert. Keine ESP32-Firmwareänderung, keine Migration.

Geräteabnahme nach Freigabe/Deployment:
1. Kinderprofil per Tippen öffnen, eigene Figur kurz auflegen. Eine aktuelle
   Aufgabe muss zu „Erledigt“ wechseln, ohne automatische Erledigung.
2. Andere Figur auflegen: direktes anderes Profil, keine alte Freigabe.
3. Figur entfernen und nach Ablauf der Freigabe erneut auflegen. Status und
   Erledigt-Button prüfen. Bei Fehler bitte Meldung im Aufgabenbereich notieren.
4. Nachholaufgaben im Kinderprofil und auf der Übersicht bei 1280 × 720
   prüfen. Bei erneutem Mehrfachbild Screenshot der gesamten Anzeige machen.
