'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import PageHeader from '@/components/ui/PageHeader';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? '';

interface HaClimateEntity {
  entity_id: string;
  name: string;
  current_temperature: number | null;
  target_temperature: number | null;
  hvac_mode: string;
}

interface HaSensorEntity {
  entity_id: string;
  name: string;
  value: number | null;
  unit: string;
  device_class: 'temperature' | 'humidity';
}

interface RoomData {
  key: string;
  label: string;
  climate?: HaClimateEntity;
  temperature?: HaSensorEntity;
  humidity?: HaSensorEntity;
}

// Explizite Zuordnung für Sensoren deren Entity-ID nicht zum Raumnamen passt.
// Schlüssel: entity_id des Sensors, Wert: room key des Ziels.
const SENSOR_ROOM_OVERRIDES: Record<string, string> = {
  'sensor.wohnzimmer_sensor_temperatur':    'kuche',
  'sensor.wohnzimmer_sensor_luftfeuchtigkeit': 'kuche',
};

// Entities, die Diagnose-/Zusatzwerte liefern (Komfort-/Eco-Sollwert, nächste
// geplante Temperatur, fremde Hardware-Sensoren wie CPU-Temperatur) und
// niemals eine eigene Karte erzeugen oder eine Raum-Karte befüllen sollen.
const EXCLUDED_MARKERS = /(_komfort_|_eco_|_nachste_geplante_|_cpu_)/;

/** Ermittelt zu welcher Raum-Karte eine Entity gehört, oder null, wenn sie
 *  ignoriert werden soll (Diagnose-/Zusatzsensoren, fremde Hardware).
 *
 *  "climate.buro"                                  → "buro"
 *  "climate.wohnzimmer_thermostat_essecke"         → "essecke"
 *  "climate.wohnzimmer_thermostat_bucherecke"      → "bucherecke"
 *  "climate.sophine_thermostat"                    → "sophine"
 *  "sensor.buro_sensor_temperatur_2"               → "buro"
 *  "sensor.buro_komfort_temperatur"                → null (ausgeschlossen)
 *  "sensor.asgard_cpu_temperatur"                  → null (ausgeschlossen)
 */
function roomKey(entityId: string): string | null {
  if (SENSOR_ROOM_OVERRIDES[entityId]) return SENSOR_ROOM_OVERRIDES[entityId];

  const id = entityId.replace(/^[^.]+\./, '');
  if (EXCLUDED_MARKERS.test(id)) return null;

  // "wohnzimmer_thermostat_essecke[_temperatur]" -> "essecke"
  let m = id.match(/^wohnzimmer_thermostat_([a-z0-9]+)/);
  if (m) return m[1];

  // "sophine_thermostat[_temperatur]" -> "sophine"
  m = id.match(/^([a-z0-9]+)_thermostat/);
  if (m) return m[1];

  // Fallback: generische Suffixe und einen abschließenden Index entfernen,
  // z.B. "buro_sensor_temperatur_2" -> "buro"
  return id
    .replace(/_(thermostat|sensor|temperatur|temperature|temp|luftfeuchtigkeit|humidity|hum|heizung).*$/, '')
    .replace(/_\d+$/, '')
    .toLowerCase();
}

function buildRooms(
  entities: HaClimateEntity[],
  sensors: HaSensorEntity[],
): RoomData[] {
  const map = new Map<string, RoomData>();

  for (const e of entities) {
    const key = roomKey(e.entity_id);
    if (!key) continue;
    map.set(key, { key, label: e.name, climate: e });
  }

  for (const s of sensors) {
    const key = roomKey(s.entity_id);
    if (!key) continue;
    if (!map.has(key)) {
      // derive label: strip device_class suffix from friendly name
      const label = s.name
        .replace(/\s+(Temperatur|Temperature|Luftfeuchtigkeit|Humidity)$/i, '')
        .trim();
      map.set(key, { key, label });
    }
    const room = map.get(key)!;
    if (s.device_class === 'temperature') room.temperature = s;
    else room.humidity = s;
  }

  return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, 'de'));
}

const STEP = 0.5;
const MIN_TEMP = 5;
const MAX_TEMP = 30;

function formatTemp(t: number | null): string {
  return t !== null ? `${t.toFixed(1)}°` : '–';
}

function TempControl({ entityId, initialTarget }: { entityId: string; initialTarget: number | null }) {
  const [target, setTarget] = useState(initialTarget ?? 20);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sendTarget = useCallback(async (temp: number) => {
    setSaving(true);
    setError(false);
    try {
      const res = await fetch(
        `${API_BASE}/api/widgets/homeassistant/climate/${encodeURIComponent(entityId)}/temperature`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ temperature: temp }) },
      );
      if (!res.ok) throw new Error();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }, [entityId]);

  const adjust = (delta: number) => {
    const next = Math.round((target + delta) / STEP) * STEP;
    if (next < MIN_TEMP || next > MAX_TEMP) return;
    setTarget(next);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => sendTarget(next), 800);
  };

  const btnStyle = (disabled: boolean) => ({
    width: 36, height: 36, borderRadius: 10, border: '0.5px solid var(--family-border)',
    background: disabled ? 'var(--family-surface2)' : 'var(--family-surface)',
    color: disabled ? 'var(--family-text3)' : 'var(--family-text)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: disabled ? 'default' : 'pointer', fontSize: 18, fontWeight: 500,
    opacity: saving ? 0.6 : 1,
  });

  return (
    <div className="flex items-center gap-2">
      <button
        style={btnStyle(target <= MIN_TEMP)}
        disabled={target <= MIN_TEMP || saving}
        onClick={() => adjust(-STEP)}
        aria-label="Temperatur senken"
      >
        −
      </button>
      <div style={{ minWidth: 52, textAlign: 'center' }}>
        <span
          className="font-sans font-semibold"
          style={{ fontSize: 16, color: error ? 'var(--family-danger)' : 'var(--family-text)' }}
        >
          {target.toFixed(1)}°
        </span>
        {saving && (
          <i className="ti ti-loader-2 animate-spin" style={{ fontSize: 11, color: 'var(--family-text3)', marginLeft: 4 }} aria-hidden="true" />
        )}
      </div>
      <button
        style={btnStyle(target >= MAX_TEMP)}
        disabled={target >= MAX_TEMP || saving}
        onClick={() => adjust(STEP)}
        aria-label="Temperatur erhöhen"
      >
        +
      </button>
    </div>
  );
}

function RoomCard({ room }: { room: RoomData }) {
  const isHeating = room.climate?.hvac_mode === 'heat';
  const hasClimate = !!room.climate;

  const currentTemp = room.temperature?.value ?? room.climate?.current_temperature ?? null;
  const targetTemp = room.climate?.target_temperature ?? null;
  const humidity = room.humidity?.value ?? null;

  return (
    <div
      className="rounded-2xl p-5 flex flex-col gap-3"
      style={{
        background: isHeating ? 'var(--family-bad)' : 'var(--family-surface)',
        border: `0.5px solid ${isHeating ? '#f9c9be' : 'var(--family-border)'}`,
      }}
    >
      {/* Header */}
      <div className="flex items-center justify-between">
        <span className="font-sans font-medium" style={{ fontSize: 15, color: 'var(--family-text)' }}>
          {room.label}
        </span>
        {hasClimate ? (
          <div className="flex items-center gap-1.5">
            <i
              className={isHeating ? 'ti ti-flame' : 'ti ti-leaf'}
              style={{ fontSize: 15, color: isHeating ? 'var(--family-danger)' : '#5cb85c' }}
              aria-hidden="true"
            />
            <span className="font-sans" style={{ fontSize: 11, color: isHeating ? 'var(--family-danger)' : '#5cb85c' }}>
              {isHeating ? 'Heizt' : 'Aus'}
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <i className="ti ti-wave-sine" style={{ fontSize: 13, color: 'var(--family-text3)' }} aria-hidden="true" />
            <span className="font-sans" style={{ fontSize: 11, color: 'var(--family-text3)' }}>Sensor</span>
          </div>
        )}
      </div>

      {/* Ist-Temperatur */}
      <div>
        <p className="font-sans" style={{ fontSize: 11, color: 'var(--family-text3)', marginBottom: 2 }}>
          {room.temperature ? 'Sensor' : 'Aktuell'}
        </p>
        <div className="flex items-end gap-3">
          <p style={{ fontSize: 36, fontWeight: 700, color: 'var(--family-text)', fontFamily: 'Georgia, serif', lineHeight: 1 }}>
            {formatTemp(currentTemp)}
          </p>
          {humidity !== null && (
            <span className="flex items-center gap-1 font-sans" style={{ fontSize: 13, color: '#378ADD', paddingBottom: 3 }}>
              <i className="ti ti-droplet" style={{ fontSize: 13, color: '#378ADD' }} aria-hidden="true" />
              {humidity.toFixed(0)} %
            </span>
          )}
        </div>
      </div>

      {/* Ziel-Temperatur mit Steuerung */}
      {hasClimate && (
        <div>
          <p className="font-sans" style={{ fontSize: 11, color: 'var(--family-text3)', marginBottom: 6 }}>
            Zieltemperatur{!isHeating && <span style={{ marginLeft: 6, color: 'var(--family-text3)' }}>(Sommermodus)</span>}
          </p>
          <TempControl entityId={room.climate!.entity_id} initialTarget={targetTemp} />
        </div>
      )}
    </div>
  );
}

export default function HeatingPage() {
  const [rooms, setRooms] = useState<RoomData[]>([]);
  const [fetchedAt, setFetchedAt] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchClimate = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/widgets/homeassistant/climate`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (Array.isArray(data.entities)) {
        setRooms(buildRooms(data.entities, data.sensors ?? []));
        setFetchedAt(data.fetched_at);
        setError(null);
      }
    } catch {
      setError('Home Assistant nicht erreichbar');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchClimate();
    const iv = setInterval(fetchClimate, 2 * 60_000);
    return () => clearInterval(iv);
  }, [fetchClimate]);

  const heatingCount = rooms.filter(r => r.climate?.hvac_mode === 'heat').length;
  const heatingRooms = rooms.filter(r => r.climate?.hvac_mode === 'heat').length;

  return (
    <div style={{ height: '100vh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
      <PageHeader title="Heizung & Klima" variant="page" />

      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '0 24px 24px' }}>
        {/* Status-Leiste */}
        <div className="flex items-center justify-between" style={{ marginBottom: 20, paddingTop: 4 }}>
          <div className="flex items-center gap-3">
            {!loading && rooms.length > 0 && (
              <span className="font-sans" style={{ fontSize: 13, color: 'var(--family-text3)' }}>
                {heatingRooms > 0 ? `${heatingCount} Raum${heatingCount !== 1 ? 'räume' : ''} heizt` : 'Keine Heizung aktiv'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {fetchedAt && (
              <span className="font-sans" style={{ fontSize: 11, color: 'var(--family-text3)' }}>
                {new Date(fetchedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr
              </span>
            )}
            <button
              onClick={fetchClimate}
              className="flex items-center justify-center rounded-xl"
              style={{ width: 36, height: 36, background: 'var(--family-surface)', border: '0.5px solid var(--family-border)' }}
              aria-label="Aktualisieren"
            >
              <i className="ti ti-refresh" style={{ fontSize: 16, color: 'var(--family-text2)' }} aria-hidden="true" />
            </button>
          </div>
        </div>

        {error && (
          <div
            className="flex items-center gap-2 rounded-xl"
            style={{ padding: '12px 16px', background: 'var(--family-bad)', border: '0.5px solid #f9c9be', marginBottom: 16 }}
          >
            <i className="ti ti-alert-circle" style={{ fontSize: 16, color: 'var(--family-danger)' }} aria-hidden="true" />
            <span className="font-sans" style={{ fontSize: 13, color: 'var(--family-danger)' }}>{error}</span>
          </div>
        )}

        {loading && (
          <div className="grid gap-4 animate-pulse" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
            {[0, 1, 2, 3].map(i => (
              <div key={i} className="rounded-2xl" style={{ height: 160, background: 'var(--family-surface3)' }} />
            ))}
          </div>
        )}

        {!loading && rooms.length > 0 && (
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
            {rooms.map(r => <RoomCard key={r.key} room={r} />)}
          </div>
        )}

        {!loading && rooms.length === 0 && !error && (
          <div className="flex flex-col items-center justify-center" style={{ paddingTop: 80, gap: 12 }}>
            <i className="ti ti-thermometer" style={{ fontSize: 48, color: 'var(--family-border-ui)' }} aria-hidden="true" />
            <p className="font-sans" style={{ fontSize: 14, color: 'var(--family-text3)' }}>Keine Geräte gefunden</p>
          </div>
        )}
      </div>
    </div>
  );
}
