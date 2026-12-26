'use client';
import { useState } from 'react';
import { Info } from 'lucide-react';
import { useControl } from './Control';
type Value = number | null;
const flags = {
  windowModeActive: 'Fensterfunktion',
  boostActive: 'Boost',
  summerActive: 'Sommerbetrieb',
  holidayActive: 'Urlaub',
  adaptiveActive: 'Adaptiv',
  adaptiveRunning: 'Anpassung läuft',
  batteryLow: 'Batterie schwach',
};
type Device = Partial<Record<keyof typeof flags, boolean | null>> & {
  deviceId: string;
  observedAt: string;
  reachable?: boolean | null;
  batteryPct?: Value;
  temperatureC?: Value;
  humidityPct?: Value;
  actualC?: Value;
  targetC?: Value;
  comfortC?: Value;
  setbackC?: Value;
  outdoorC?: Value;
  healthCode?: Value;
  errorCode?: Value;
};
export type Snapshot = { sentAt: string | null; serverAt: string; states: Device[] };
const stamp = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const date = (v?: string | null) => (v ? stamp.format(new Date(v)) + ' Uhr' : '–');
const num = (v?: Value, unit = ' °C') =>
  v == null ? '–' : v.toLocaleString('de-DE', { maximumFractionDigits: 2 }) + unit;
const percent = (v?: Value) => num(v, ' %');
const rooms = [
  ['buero', 'Büro'],
  ['kueche', 'Küche'],
  ['essecke', 'Essecke'],
  ['buecherecke', 'Bücherecke'],
  ['schlafzimmer', 'Schlafzimmer'],
  ['samu', 'Samu'],
  ['smilla', 'Smilla'],
  ['sophine', 'Sophine'],
  ['silja', 'Silja'],
];
const sensors = [
  ['buero', 'Büro'],
  ['wohnzimmer', 'Wohnzimmerzone'],
  ['schlafzimmer', 'Schlafzimmer'],
];
const keys = Object.keys(flags) as (keyof typeof flags)[];
// Shown on the tile itself; the rest (adaptive control, summer, holiday) only behind the info symbol.
const visible: (keyof typeof flags)[] = ['windowModeActive', 'boostActive', 'batteryLow'];
export default function LokiHeating({
  data,
  now,
  unavailable,
  reload,
}: {
  data: Snapshot;
  now: number;
  unavailable: boolean;
  reload?: () => void;
}) {
  const control = useControl(now, reload);
  const [info, setInfo] = useState<string>();
  const find = (id: string) => data.states.find((d) => d.deviceId === id);
  const station = find('buderus_km100');
  const stale = (at: string, seconds: number) => now - Date.parse(at) >= seconds * 1000;
  const down = !data.sentAt || stale(data.sentAt, 180);
  const muted = down || unavailable;
  function status(d: Device | undefined, interval: number) {
    if (!d) return 'Noch keine Daten';
    if (muted) return '';
    if (d.reachable === false) return 'Unerreichbar';
    if (stale(d.observedAt, interval * 3)) return 'Veraltet';
    return d.reachable === null ? 'Erreichbarkeit unbekannt' : '';
  }
  function foot(d: Device | undefined, interval: number) {
    const note = status(d, interval);
    return (
      <div className="mt-2 text-xs text-family-text2 flex flex-wrap items-center justify-between gap-1">
        <span>{date(d?.observedAt)}</span>
        {note && <span className="text-family-warning font-semibold">{note}</span>}
      </div>
    );
  }
  function room([id, label]: string[]) {
    const d = find('thermostat_' + id);
    const active = keys.filter((k) => visible.includes(k) && d?.[k] === true).map((k) => flags[k]);
    const note = status(d, id === 'buero' ? 60 : 30);
    const open = info === id;
    return (
      <article key={id} className="rounded-2xl border border-family-border bg-family-surface p-4">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-lg font-bold">{label}</h3>
          <button
            type="button"
            aria-label={'Details ' + label}
            aria-expanded={open}
            onClick={() => setInfo(open ? undefined : id)}
            className="-m-2 grid size-11 shrink-0 place-items-center rounded-full text-family-text3"
          >
            <Info size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-3xl font-bold tabular-nums" aria-label={'Ist ' + num(d?.actualC)}>
            {num(d?.actualC)}
          </span>
          <span className="text-family-text2">Soll {num(d?.targetC)}</span>
        </div>
        {(note || active.length > 0 || !!d?.errorCode) && (
          <p className="mt-1 text-sm font-semibold text-family-warning">
            {[note, ...active, d?.errorCode ? 'Fehlercode ' + d.errorCode : ''].filter(Boolean).join(' · ')}
          </p>
        )}
        {control.device('thermostat_' + id)}
        {open && (
          <div className="mt-3 space-y-1 rounded-xl bg-family-surface2 p-3 text-xs text-family-text2" data-details>
            <p>Messung {date(d?.observedAt)}</p>
            <p className={d?.batteryLow ? 'font-bold text-family-danger' : ''}>Akku {percent(d?.batteryPct)}</p>
            {control.details('thermostat_' + id)}
            {d && (
              <>
                <dl>
                  {keys.map((k) => (
                    <div key={k} className="flex justify-between gap-2">
                      <dt>{flags[k]}</dt>
                      <dd>{d[k] == null ? '–' : d[k] ? 'Ja' : 'Nein'}</dd>
                    </div>
                  ))}
                </dl>
                <p>
                  Komfort {num(d.comfortC)} · Absenkung {num(d.setbackC)} · Fehlercode {d.errorCode ?? '–'}
                </p>
              </>
            )}
          </div>
        )}
      </article>
    );
  }
  return (
    <div className="space-y-4 pb-4">
      <div
        className={
          'flex flex-wrap justify-between gap-2 rounded-2xl px-4 py-3 ' +
          (muted ? 'bg-family-warm text-family-warning' : 'bg-teal-900 text-white')
        }
      >
        <div>
          <p className="font-bold">
            {!data.sentAt
              ? 'Noch keine Heizungsdaten'
              : down
                ? 'Keine neuen Heizungsdaten · Werte veraltet'
                : unavailable
                  ? 'Letzter Stand · möglicherweise veraltet'
                  : 'Heizungsdaten aktuell'}
          </p>
          <p className="text-sm">Stand · {date(data.sentAt)}</p>
        </div>
        <div>
          <p className="font-bold">
            Außen {num(station?.outdoorC)} · Heizkessel{' '}
            {station?.healthCode == null ? '–' : ['OK', 'Wartung', 'Fehler'][station.healthCode]}
          </p>
          <p className="text-sm">
            {date(station?.observedAt)} {status(station, 60)}
          </p>
        </div>
      </div>
      {control.banner}
      {control.dialog}
      <section>
        <h2 className="font-bold mb-2">Raumfühler</h2>
        <div className="grid gap-3 md:grid-cols-3">
          {sensors.map(([id, label]) => {
            const d = find('timmerflotte_' + id);
            return (
              <article key={id} className="bg-family-surface rounded-2xl border border-family-border px-4 py-3">
                <h3 className="font-bold text-family-success">{label}</h3>
                <p className="text-xs text-family-text2">
                  {id === 'wohnzimmer' ? 'Küche, Essecke und Bücherecke' : 'Temperatur und Luftfeuchte'}
                </p>
                <p className="mt-1 flex flex-wrap gap-x-3 items-baseline">
                  <strong className="text-xl">{num(d?.temperatureC)}</strong>
                  <span>Feuchte {percent(d?.humidityPct)}</span>
                  <span className="text-sm text-family-text2">Akku {percent(d?.batteryPct)}</span>
                </p>
                {foot(d, 300)}
              </article>
            );
          })}
        </div>
      </section>
      {['Erdgeschoss', 'Obergeschoss'].map((floor, i) => (
        <section key={floor}>
          <h2 className="font-bold mb-2">{floor} · Heizkörper</h2>
          <div
            className={
              'grid gap-3 items-start sm:grid-cols-2 lg:grid-cols-3 ' +
              (i ? 'xl:grid-cols-5' : 'xl:grid-cols-4')
            }
          >
            {(i ? rooms.slice(4) : rooms.slice(0, 4)).map(room)}
          </div>
        </section>
      ))}
    </div>
  );
}
