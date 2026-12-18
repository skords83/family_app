# Guthaben, Wünsche und Familienkino

Die Bereitstellung erzeugt leere Verwaltungsstrukturen. Die einmalige Umrechnung erfolgt erst unter Elternbereich → Punkte. Es wird eine Backend-Instanz vorausgesetzt. Vorher PostgreSQL sichern, die Sicherung prüfen und direkte Einlösungen in Donetick vermeiden. Offene Altanträge unter Belohnungen, alte Aufgaben unter Nutzer und offene Donetick-Prüfungen unter Aufgaben abschließen.

Die Vorschau zeigt je Kinderkonto das Guthaben geteilt durch zehn, auf ganze Punkte gerundet (94 → 9, 95 → 10). Negative Salden müssen zuerst geklärt werden. Beim Aktivieren werden die geprüften Salden erneut verglichen, als Ausgangsstand gespeichert und mit je einer Differenzbuchung angepasst. Elternkonten bleiben unverändert. Der alte Generator, die bisherigen Aufgabenbuchungen, die bisherige Einlösung und die Rückschaltung der Aufgabenquelle werden gesperrt. Eine Rückkehr zur vorherigen Version erfordert eine geplante Wiederherstellung einschließlich Abgleich aller zwischenzeitlichen Buchungen.

Ab dem Start zählen nur danach erbrachte und endgültig bestätigte Leistungen mit eindeutiger Zuordnung und historischen Punkten. Test-IDs sind ausgeschlossen. Die Familien-App liest Donetick regelmäßig und nach Aktionen. Sie verwendet einen eindeutigen Buchungsbezug je Verlaufseintrag. Eine Änderung der Quelle oder Zuordnung unterbricht den Import. Hinweise unter Punkte prüfen. Spätere Änderungen und Stornos in Donetick erfordern gegebenenfalls eine manuelle Gegenbuchung. Der Saldo für Einlösungen wird in der Familien-App geführt.

Unter Belohnungen öffnen Eltern Sparziele und jeweils einen Kinoabend. Der Abend selbst ist kostenlos. Im gekoppelten Kinderprofil gibt die Figur den eigenen Anteil frei. Das Eingabefeld setzt den gesamten eigenen Beitrag. Bis zur vollen Finanzierung lässt sich dieser ändern oder zurückziehen. Bei vollständiger Finanzierung können die Eltern freigeben, anschließend einlösen oder absagen. Eine Einlösung belastet alle beteiligten Konten in derselben Transaktion. Bei Ausfall ist eine einmalige Erstattung unter den abgeschlossenen Wünschen möglich. Das Ende eines Kinoabends hebt nur seine noch offenen Reservierungen auf.

Der Katalog enthält feste Preise ohne Altersfaktor. Das Dashboard zeigt den Kinofortschritt. Die alten Buchungen und Einlösungen bleiben in PostgreSQL erhalten. Die Freigabe für freiwillige Zusatzaufgaben und persönliche Übungsziele ist separat vorgesehen.

## Filmwahl und Elternzuschuss

Unter Belohnungen ist die Familienentscheidung kostenlos voreingestellt. Beim Elternkino tragen die Eltern einen Film ein. Beim kostenlosen Wunschkino ist ein Kind an der Reihe, beginnend in alphabetischer Reihenfolge. Erst ein beendeter Abend mit freigegebenem Film schaltet zum nächsten Kind weiter.

Bei der Kinderwahl teilen sich höchstens zwei Kinder insgesamt 15 Punkte. Erst nach voller Finanzierung kann eines dieser Kinder den Film vorschlagen. Bei zwei Beteiligten bestätigt das zweite Kind denselben Titel über sein Profil. Ein anderer Vorschlag startet die Abstimmung neu. Die Eltern können einen neuen Vorschlag erbitten, ohne die Reservierungen aufzuheben. Nach der Filmfreigabe erfolgt die Abbuchung separat über „Einlösen und abbuchen“. Bei Absage der Filmauswahl entscheidet die Familie kostenlos. Snacks bleiben unabhängig. Bereits geöffnete Abende mit festgelegtem Film behalten ihre bisherige Auswahl.

Für freigeschaltete Sparziele setzt „Elternzuschuss gesamt“ den gewünschten Gesamtbetrag bis zur Freigabe. Null entfernt den Zuschuss. Der Zuschuss zählt für den Fortschritt und wird auf keinem Konto verbucht. Einlösung und Erstattung betreffen ausschließlich die Anteile der Kinder.
