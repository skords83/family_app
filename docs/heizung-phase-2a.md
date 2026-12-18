# Heizung auf dem Wanddisplay · Phase 2A

Die Seite /heating zeigt in der Betriebsart loki Messwerte von neun FRITZ!-Thermostaten, drei TIMMERFLOTTE-Raumfühlern und Buderus KM100. Die Wohnzimmerzone umfasst Küche, Essecke und Bücherecke. Die Fensterfunktion ist eine Meldung des Thermostats. Sie sagt nichts über die tatsächliche Fensterstellung aus.

## Stand und Rückweg

Der Branch enthält die Vorbereitung. Weder die produktive HTTPS-Strecke noch Geräte wurden damit getestet. Kein laufendes System wird durch die Tests benötigt. Der hier beschriebene Wechsel erfordert eine gesonderte Freigabe.

- Die bisherige Betriebsart homeassistant bleibt Standard. Der Dienst ist in Svens Installation außer Betrieb. Dieser Rückweg stellt die alte Softwarekonfiguration wieder her und garantiert keine Messwerte.
- Vor der späteren Umstellung die bisherige Compose-Konfiguration, Image-Versionen und Datenbank sichern. Die Migration ergänzt beim Backend-Start die Tabellen heating_gateways und heating_devices. Keine Bestandsdaten werden konvertiert. Wiederholte Ausführung ist vorgesehen.
- Für den Wechsel HEATING_SOURCE im Backend explizit auf loki setzen und FAMILY_TELEMETRY_TOKEN nur in den geschützten Umgebungen von Loki und Backend hinterlegen. Dafür später 32 kryptografisch zufällige Bytes als Base64url ohne Padding verwenden. Keine NEXT_PUBLIC-Variable. HA_URL, HA_TOKEN und APPLIANCE_WEBHOOK_SECRET bleiben getrennt. Bei loki sind die HA-Routen auch für alte Browser gesperrt.
- Den zusätzlichen Traefik-Router aus docker-compose.yml berücksichtigen. Nur der genaue POST an https://family.skords.de/api/smarthome/v1/heating hat eigene Bearer-Authentifizierung. GET verlangt die gültige family_session und bleibt unter ForwardAuth. Nach dem Wechsel den neuen PWA-Worker sowie die Antwort ohne Cache prüfen.
- Auf Loki bleiben FAMILY_HEATING_ENABLED, Zeitgeber und HTTP-Node bis zur separaten Freigabe deaktiviert. Ziel ist die genannte URL ohne Redirect, Query oder abschließenden Schrägstrich. Erst den vereinbarten Test über Traefik abnehmen. Anschließend echte Zeitstempel und Werte über mindestens fünf Minuten vergleichen. Keine vollständigen Nachrichten oder Tokens protokollieren.
- Rückweg nach Freigabe über Stoppen des Senders, Rückstellen der Quelle und Wiederherstellen der bisherigen Router- und Image-Konfiguration. Die neuen Tabellen können erhalten bleiben.

## Vertrag

POST benötigt application/json und Authorization mit Bearer-Token. 32 KiB, zehn authentifizierte Anfragen pro Minute für einen Loki je Backend-Prozess. Für mehrere Replikate einen gemeinsamen Limiter vorsehen. Der interne Familienschlüssel local entspricht der einen Familie pro Installation. Die Nutzdaten dürfen keine Familie auswählen.

schemaVersion 1, gatewayId loki, sentAt und states. Die Typen, Messgrenzen und 13 Geräte-IDs stehen in backend/src/lib/heating.ts. Jedes enthaltene Gerät liefert den vollständigen Felderbestand. Unbekannte Werte werden als null gesendet. Zeitangaben sind UTC mit Millisekunden. Mehr als 60 Sekunden Zukunft sind unzulässig.

HTTP 204 ohne Inhalt folgt nach COMMIT, auch für Wiederholungen und leere Listen. Bei einem Fehler in der Transaktion folgt 503. Weitere Fehler sind 400 oder 422 für ungültige Daten, 401 für ungültige Authentifizierung, 403 für ein fremdes Gateway, 413 für Übergröße, 415 für falschen Inhaltstyp und 429 für das Anfragelimit. Deaktivierter Eingang oder fehlende Schlüsselkonfiguration ergibt 503.

GET liefert source und bei loki zusätzlich serverAt, sentAt und states. Ausschließlich ein neueres observedAt ersetzt den vollständigen Gerätezustand. sentAt steigt unabhängig davon. Die UI lädt alle 30 Sekunden, ermittelt das Alter anhand der Serverzeit und zeigt Berliner Ortszeit. Ein Gateway ist nach 180 Sekunden veraltet, ein einzelnes Gerät nach drei Quellintervallen. Das sind 90 Sekunden für Küchen-, Wohn- und OG-Thermostate, 180 Sekunden für Bürothermostat und Buderus, 900 Sekunden für die drei Raumfühler. Bei einer fehlenden Sitzung wird die lokale Anzeige geleert.

## Lokale Prüfung

Nach dem Backend-Build kann im Backend mit installiertem PGlite-Testpaket folgender Test in einer isolierten Datenbank laufen.

```sh
TEST_PGLITE=1 node --test test/heating.test.cjs
```

Der Test nutzt nur eine temporäre Loopback-Adresse und generierte Testschlüssel. Am Wanddisplay und Handy mit simulierten Zuständen 0 °C, fehlende Werte, Offline-Gerät, frisches Gateway mit altem Raumfühler, Signalverlust, Wiederkehr und abgelaufene Sitzung prüfen. Es darf keine Temperatursteuerung erscheinen.
