# Family-App NFC-Leser – ESP32 + PN532 (Entwurf)
Dieser Arduino-Sketch ersetzt die verlorene Leser-Firmware; die Familien-App selbst wird nicht geändert. **Erster Hardware-Funktionstest am 27.12.2026 erfolgreich; Dauerbetrieb noch nicht abgenommen.** Board, PN532-Transport, GPIO-Belegung, Versorgung und ggf. Reset-Leitung vor Upload am tatsächlichen Aufbau verifizieren. Nicht blind die Beispielpins übernehmen.

## Einrichtung
1. Arduino IDE: Sven hat ein AZDelivery ESP32 NodeMCU Dev Kit C mit ESP32-WROOM-32 und CP2102 (USB-C) bestätigt. Als Ausgangspunkt „ESP32 Dev Module“ mit Arduino-ESP32 Core 3.x wählen (am vorhandenen Board wurde Core 4.0.0 erfolgreich kompiliert und geflasht); Flashgröße/Port am konkreten Board prüfen. Die Fotos vom 27.12. zeigen SPI am vorhandenen Lesermodul; GPIOs entsprechend der sichtbaren Steckerpositionen (siehe Tabelle unten). Als NFC-Bibliothek [Seeed-Studio PN532-Arduino](https://github.com/Seeed-Studio/PN532) ab v1.1.0 installieren (I2C/SPI/HSU-Unterstützung ohne globale Build-Flags). Nicht mit Adafruit-PN532 oder der älteren Elechouse-Bibliothek verwechseln.
2. Sketch `family_nfc_reader/family_nfc_reader.ino` öffnen. `ReaderConfig.example.h` lokal als `ReaderConfig.h` kopieren. SPI und die auf den Fotos identifizierten GPIOs sind in der Vorlage voreingestellt. Vor Upload nochmals am Board abgleichen.
3. Bestehende WLAN-Daten und den bereits am Backend konfigurierten `ESP32_DEVICE_KEY` eintragen. Schlüssel nicht in Git einchecken oder im Chat teilen. `ReaderConfig.h` ist absichtlich ignoriert.
4. Eine vertrauenswürdige Root-CA der tatsächlichen TLS-Zertifikatskette von family.skords.de als PEM eintragen. Kein `setInsecure()`, kein HTTP, keine Weiterleitungen. Die Uhr wird per NTP synchronisiert; vor gültiger Uhrzeit kein Scan-POST.
5. Serial Monitor: 115200 Baud. Vor Upload möglichst die vorhandene Flash-Firmware lokal sichern; die dafür nötigen Parameter hängen vom konkreten ESP32-Modell ab. Dann zunächst kompilieren und erst nach Abgleich flashen.

## Vorhandene Verdrahtung (Fotoabgleich 27.12.2026)

| PN532 | Kabelfarbe | ESP32 |
|---|---|---|
| SCK | Orange | GPIO18 |
| MISO | Gelb | GPIO19 |
| MOSI | Violett | GPIO23 |
| SS | Grau | GPIO5 |
| VCC | Rot | offenbar 3V3 (Beschriftung vor Upload prüfen) |
| GND | Braun/dunkel | GND |

IRQ und RSTO sind nicht angeschlossen. Kein separater RSTPD_N-Anschluss sichtbar; Reset-Pin bleibt -1. Die DIP-Schalter stehen für SPI, sofern der vorhandene Anschluss wie bisher arbeitet; auf dem Foto ist ihre genaue Stellung nicht eindeutig lesbar. Keine Änderung der Verdrahtung oder Versorgung erforderlich, sofern Fotoabgleich am Board stimmt.

## Verhalten
- Mehrfachmessungen einer Figur werden entprellt. Zwei aufeinanderfolgende gültige UID-Messungen lösen maximal einen Zustellversuch aus. Drei gesunde Leer-Messungen und mindestens 700 ms Leerzeit erlauben eine erneute Auflage derselben Figur. Ein stabil erkannter anderer Tag darf direkt folgen. Nach Neustart erst leeres Lesefeld erforderlich.
- Höchstens 16 POST-Versuche pro rollender Minute (Backend: 20/Minute, geteilter Auth-Limiter). HTTP 429 respektiert numerisches Retry-After (mindestens 60 Sekunden); kein dauerhaftes Blockieren. WLAN-/API-Fehler führen nicht zu verzögerten Scan-Wiederholungen. Figur abnehmen und erneut auflegen.
- Ziel: HTTPS POST /api/auth/nfc-login, X-Device-Key, JSON mit großgeschriebener hexadezimaler UID einschließlich führender Nullen. Die bestehende serverseitige NFC-Berechtigung bleibt unverändert.
- Begrenzte RF-Aktivierungsversuche sowie Host-Timeout, PN532-Firmware-Abfrage bei fehlgeschlagenem Lesen, erneute Initialisierung bei Modulfehlern, ESP32 Task-Watchdog als letzte Rückfallebene. Nur mit tatsächlich angeschlossenem aktiv-low RSTPD_N kann der PN532 hardwareseitig zurückgesetzt werden; RSTO ist kein Reset-Eingang. Ohne Reset-Leitung ist vollständige Erholung von einem physisch blockierten NFC-Modul nicht garantiert.
- WLAN-Reconnect ohne endloses Warten; TLS- und HTTP-Timeouts, Connection Close, explizite Freigabe. Status alle 30 s: Scans, Anfragen, Erfolge, Fehler, freier/minimaler Heap, WLAN/PN532-Status; keine UID/Passwörter/Tokens/Antwortkörper.

## Prüfung
Host-Test ohne Arduino-Toolchain:
```sh
g++ -std=c++14 -Wall -Wextra -Werror firmware/tests/scan_policy_test.cpp -o /tmp/family-nfc-policy-test
/tmp/family-nfc-policy-test
```
Deckt Boot mit aufgelegtem Tag, Dauerauflage (10000 Messungen), kurzzeitige Leselücken, Modulfehler, Wechsel/Wiederauflage, Rate-Limit, Retry-After sowie millis-Überlauf ab. Dieser Test prüft **nicht** das PN532-Protokoll, die Kompatibilität der Arduino-Bibliotheken oder den realen HTTPS-Transport.

Hardware-Abnahme (nach Kompilierung): zuerst serielle Logs prüfen, eine Figur 30 Sekunden liegen lassen (ein POST), abnehmen/erneut auflegen (neuer POST), verschiedene Figuren wechseln, WLAN trennen/wiederherstellen (kein verspäteter POST), über mehrere Minuten wiederholt scannen und Heap/Fehler beobachten, 429 nur mit kontrolliertem Testserver simulieren. Kein produktiver Lasttest. Bei Hängern noch vor dem Abziehen Status/seriellen Log und Zeitpunkt sichern. Erst nach bestandener Abnahme als Dauerbetrieb verwenden.

### Hardware-Funktionstest 27.12.2026
- ESP32-D0WD-V3, 4 MB Flash, SPI, PN532-Firmware 1.6 (Antwort 0x32010607). Vollständiges Original-Flash-Backup lokal beim Betreiber vorhanden.
- Die Initialisierung scheiterte zunächst an SAMConfig trotz gültiger Firmware-Antwort. Die im Sketch enthaltene Korrektur nutzt den Transport direkt: ACK prüfen, Antwort mit endlichem Timeout lesen und exakt null Nutzdaten als Erfolg akzeptieren (auch für RFConfiguration). Kein Bibliotheks-Patch erforderlich.
- Nach dem erneuten Flashen: reader=1, wifi=1, fünf HTTP-200-Antworten, keine gemeldeten Leserfehler, freier Heap zwischen den Anfragen rund 225 kB; richtige Kinderprofile und keine Schleife bei liegenbleibendem Tag laut Betreiber.
- Direkter Wechsel zwischen geöffneten Profilen noch nicht möglich: Die App verarbeitet auf der Profilseite NFC-Ereignisse für Freigaben/Übung, navigiert dort aber nicht zu anderen Profilen. Separater Frontend-UX-Punkt, keine Änderung an Berechtigungen in diesem PR.
- Langzeitstabilität, Verbindungsabbrüche und Erholung von einem tatsächlich blockierten PN532 bleiben zu prüfen. Das Fehlen einer Reset-Leitung bleibt eine Hardware-Einschränkung.
