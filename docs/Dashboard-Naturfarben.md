# Dashboard-Überarbeitung – visuelle Vorabnahme
- Basis: main 584beffd (Heizungsabschluss #19). Keine Änderungen an Backend, Heizungen, Node-RED, Deployment, Authentifizierung oder NFC.
- Ziel: 1280 × 720, ungefähr 40/60, vier Kinderkarten; zusätzliche Kinder dynamisch ohne Platzhalter.
- Aufgabenklassifizierung bleibt unverändert. Aktuelle Aufgaben erscheinen bis drei als Piktogrammkacheln, darüber als Liste mit genauer Restanzahl. Nachholen, Elternbestätigung und spätere Aufgaben werden zusammengefasst. Das bestehende Profil bleibt der vollständige Zugang.
- Elternprofile in der Navigation verlinken auf die bisherigen Profilrouten; es werden keine Freigaben erteilt. Der alte Punktestand wird ausschließlich in der bisherigen Legacy-Betriebsart dargestellt (kein Vermischen mit Donetick-Shop-Punkten).
- Familienkino: kompakter gemeinsamer Fortschritt, vollständiges bestehendes Detailfenster per Antippen. Wetter: regelbasierte Hinweise, keine Kleidungsempfehlung aus veralteten Daten. Speiseplan: identischer Aufbau aller Mahlzeiten, Bild für die nächste Mahlzeit.
- Naturfarben sind auf das Dashboard begrenzt; dunkle Darstellung folgt der Browserpräferenz. Bestehende Nachtabdunklung unverändert.

## Reproduzierbare Browserprüfung (ohne Backend)
Im Frontend die Abhängigkeiten aus dem eigenen Lockfile installieren (wie in Validate). Dann lokal starten:
```sh
cd frontend
npm run dev
# zweites Terminal:
cd frontend
mkdir -p /tmp/dashboard-shots
SCREENSHOT_DIR=/tmp/dashboard-shots node tests/dashboard-naturfarben-layout.mjs
```
Bei lokal installiertem Chromium optional `CHROMIUM_PATH=/pfad/zu/chromium`. Die Browserprüfung blockiert den Service Worker und beantwortet die API ausschließlich mit synthetischen Testdaten. Kein produktiver Zugriff. Sie prüft 1280 × 720 morgens, mittags, abends und dunkel sowie 1024 × 600 und Smartphone, Profilzugänge und Kinodetailfenster. `BASELINE=1` kann gegen die unveränderte main-Version verwendet werden, um Vergleichsbilder ohne neue Layout-Assertions zu erzeugen.

Alternativ kann die isolierte React-Vorschau ohne Next-Dev-Server gestartet werden:
```sh
cd frontend
SCREENSHOT_DIR=/tmp/dashboard-shots node tests/render-dashboard-preview.mjs
```
Sie bündelt die tatsächlichen Komponenten und Tailwind-CSS; nur Next-Link und Router sind für die Vorschau ersetzt. Schrift fällt auf Arial zurück. Für Umgebungen ohne CDN-Zugriff kann `TABLER_DIR` auf das dist-Verzeichnis des Pakets @tabler/icons-webfont@3 gesetzt werden. Bei 1024 × 600 und kleineren Viewports darf die Seite vertikal scrollen, damit keine Aufgaben abgeschnitten werden.

Vor dem Merge: visuelle Abnahme am Küchendisplay, CI, insbesondere bei vollen Aufgabenlisten und langen Terminen. Merge löst automatisches Deployment aus und bleibt Sven vorbehalten.

## Vorabnahme
Mit einer isolierten React-/Tailwind-Vorschau und synthetischen Testdaten in Chromium geprüft: 1280 × 720 ohne Seiten-Scrollen in den normalen Tageszeit-/Dunkel- und Aufgabenlast-Szenarien; 1024 × 600 und Smartphone ohne horizontalen Überlauf bzw. abgeschnittene Kinderkartenelemente, mit vertikalem Scrollen. Die ursprüngliche main-Ansicht wurde mit denselben Testdaten gerendert. Der native Next-Dev-Lauf war in der Testumgebung wegen Lade-/Hydrationsproblemen nicht vollständig prüfbar; CI und der tatsächliche Kiosk-Test bleiben vor der Freigabe offen.
