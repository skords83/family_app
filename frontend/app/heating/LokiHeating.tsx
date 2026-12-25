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
      <div className="mt-2 text-xs text-stone-600 flex flex-wrap items-center justify-between gap-1">
        <span>{date(d?.observedAt)}</span>
        {note && <span className="text-amber-900 font-semibold">{note}</span>}
      </div>
    );
  }
  function room([id, label]: string[]) {
    const d = find('thermostat_' + id);
    const active = keys.filter((k) => d?.[k] === true).map((k) => flags[k]);
    return (
      <article key={id} className="bg-white rounded-2xl p-4 border border-stone-200">
        <div className="flex items-center justify-between gap-1 flex-wrap">
          <h3 className="font-bold text-lg">{label}</h3>
          <span className={'text-sm ' + (d?.batteryLow ? 'text-red-800 font-bold' : 'text-stone-600')}>
            Akku {percent(d?.batteryPct)}
          </span>
        </div>
        <div className="flex items-baseline flex-wrap gap-x-3 mt-2">
          <span className="text-2xl font-bold" aria-label={'Ist ' + num(d?.actualC)}>
            {num(d?.actualC)}
          </span>
          <span className="text-sm text-stone-700">Soll {num(d?.targetC)}</span>
        </div>
        {foot(d, id === 'buero' ? 60 : 30)}
        {control.device('thermostat_' + id)}
        {active.length > 0 && (
          <p className="text-sm font-semibold text-amber-900 mt-1">{active.join(' · ')}</p>
        )}
        {!!d?.errorCode && <p className="text-sm text-red-800">Fehlercode {d.errorCode}</p>}
        {d && (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer py-1 text-teal-900 font-semibold">Betriebsdaten</summary>
            <dl className="mt-1">
              {keys.map((k) => (
                <div key={k} className="flex justify-between">
                  <dt>{flags[k]}</dt>
                  <dd>{d[k] == null ? '–' : d[k] ? 'Ja' : 'Nein'}</dd>
                </div>
              ))}
            </dl>
            <p>
              Komfort {num(d.comfortC)} · Absenkung {num(d.setbackC)}
            </p>
            <p>Fehlercode {d.errorCode ?? '–'}</p>
          </details>
        )}
      </article>
    );
  }
  return (
    <div className="space-y-4 pb-4">
      <div
        className={
          'flex flex-wrap justify-between gap-2 rounded-2xl px-4 py-3 ' +
          (muted ? 'bg-amber-100 text-amber-950' : 'bg-teal-900 text-white')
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
              <article key={id} className="bg-white rounded-2xl border border-stone-200 px-4 py-3">
                <h3 className="font-bold text-teal-900">{label}</h3>
                <p className="text-xs text-stone-600">
                  {id === 'wohnzimmer' ? 'Küche, Essecke und Bücherecke' : 'Temperatur und Luftfeuchte'}
                </p>
                <p className="mt-1 flex flex-wrap gap-x-3 items-baseline">
                  <strong className="text-xl">{num(d?.temperatureC)}</strong>
                  <span>Feuchte {percent(d?.humidityPct)}</span>
                  <span className="text-sm text-stone-600">Akku {percent(d?.batteryPct)}</span>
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
