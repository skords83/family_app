'use client';
import { useState } from 'react';
type Totals = {
  duties: number;
  bonus: number;
  practice: number;
  spent: number;
  refunds: number;
  corrections: number;
};
type Wallet = { balance: number; reserved: number; free: number };
type Period = Wallet & {
  start: string;
  today: string;
  days: number;
  opening: number;
  total: Totals;
  children: (Wallet & Totals & { id: string; name: string })[];
  trend: { day: string; balance: number }[];
  rewards: { title: string; count: number; returned: number; points: number }[];
};
export type Report = { week: Period; month: Period; undated: boolean };
const date = (v: string) => v.split('-').reverse().join('.');
const number = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 1 });
const signed = (n: number) => (n > 0 ? '+' : '') + number(n);
const earned = (t: Totals) => t.duties + t.bonus + t.practice;
const row = 'flex items-center justify-between gap-2 flex-wrap';
function Sources({ t }: { t: Totals }) {
  const parts = [
    ['Pflichtaufgaben', t.duties, 'bg-teal-700'],
    ['Bonus', t.bonus, 'bg-amber-500'],
    ['Ziele', t.practice, 'bg-indigo-500'],
  ] as const;
  return (
    <>
      <div className="flex h-2 rounded-full bg-family-surface2 overflow-hidden my-2" aria-hidden>
        {parts.map(([k, n, c]) => (
          <span key={k} className={c} style={{ width: (100 * n) / Math.max(earned(t), 1) + '%' }} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {parts.map(([k, n, c]) => (
          <span key={k}>
            <i className={'inline-block w-2 h-2 rounded-full mr-1 ' + c} />
            {k} <b>{n}</b>
          </span>
        ))}
      </div>
    </>
  );
}
function Trend({ period: p }: { period: Period }) {
  const values = [p.opening, ...p.trend.map((d) => d.balance)];
  const low = Math.min(...values),
    high = Math.max(...values);
  const line = values
    .map((v, i) =>
      [4 + (i * 592) / p.days, high === low ? 48 : 88 - ((v - low) * 80) / (high - low)].join(','),
    )
    .join(' ');
  return (
    <div className="rounded-xl bg-family-surface2 p-3">
      <div className={row}>
        <strong>Guthaben im Verlauf</strong>
        <span>
          {p.opening} → {p.balance} Pkt.
        </span>
      </div>
      <svg
        role="img"
        aria-label={
          'Guthaben von ' +
          p.opening +
          ' auf ' +
          p.balance +
          ' Punkte, Tiefststand ' +
          low +
          ', Höchststand ' +
          high
        }
        viewBox="0 0 600 96"
        className="w-full my-2"
      >
        <polygon points={'4,96 ' + line + ' 596,96'} fill="#d2ece5" />
        <polyline
          points={line}
          stroke="#126657"
          fill="none"
          strokeWidth="3"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <details>
        <summary className="cursor-pointer text-sm text-family-success">
          Tageswerte · Minimum {low}, Maximum {high}
        </summary>
        <div className={row + ' mt-2'}>
          <span>Anfangsbestand</span>
          <b>{p.opening}</b>
        </div>
        {p.trend.map((d) => (
          <div key={d.day} className={row}>
            <span>{date(d.day)}</span>
            <b>{d.balance}</b>
          </div>
        ))}
      </details>
    </div>
  );
}
export function PointReport({ report }: { report: Report }) {
  const [range, choose] = useState<'week' | 'month'>('week');
  const p = report[range],
    t = p.total;
  const count = p.rewards.reduce((s, w) => s + w.count, 0);
  return (
    <section className="rounded-2xl bg-family-surface border border-family-border p-4 space-y-4 text-stone-900 text-sm tabular-nums">
      <div className={row}>
        <h2 className="text-xl font-bold">Punktebilanz</h2>
        <div className="rounded-xl p-1 bg-family-surface2 flex">
          {(['week', 'month'] as const).map((k) => (
            <button
              type="button"
              key={k}
              aria-pressed={range === k}
              onClick={() => choose(k)}
              className={
                'px-3 py-2.5 rounded-lg font-semibold ' +
                (range === k ? 'bg-teal-800 text-white' : 'text-family-text2')
              }
            >
              {k === 'week' ? 7 : 28} Tage
            </button>
          ))}
        </div>
      </div>
      <p className="text-family-text2">
        {date(p.start)} – {date(p.today)} · Berlin · heute bisher
        {p.days < (range === 'week' ? 7 : 28) && (
          <span className="block">
            Seit der Umstellung liegen{' '}
            {p.days === 1 ? 'Daten für einen Tag vor.' : 'Daten für ' + p.days + ' Tage vor.'}
          </span>
        )}
      </p>
      <div className="flex flex-wrap gap-3 justify-between bg-teal-950 text-white rounded-xl p-4">
        {[
          ['Verdient', earned(t)],
          ['Ausgegeben', t.spent],
          ['Saldo', signed(p.balance - p.opening)],
        ].map(([label, n]) => (
          <div key={label}>
            {label}
            <strong className="block text-2xl">{n}</strong>
          </div>
        ))}
      </div>
      <div>
        <h3 className="font-bold">Herkunft der Punkte</h3>
        <Sources t={t} />
      </div>
      <p>
        Erstattungen <b>{signed(t.refunds)}</b> · Korrekturen und Sonstiges <b>{signed(t.corrections)}</b>
      </p>
      <Trend period={p} />
      <div>
        <h3 className="text-base font-bold">Aktuell verfügbar</h3>
        <p className="text-lg">
          <b>{p.free} frei</b> · {p.reserved} reserviert
        </p>
        <p className="text-family-text2">Reservierungen zählen erst beim Einlösen als Ausgabe.</p>
      </div>
      <div>
        <h3 className="text-base font-bold">Nach Kind</h3>
        {!!p.children.length && (
          <p className="mb-2">Ø {number(earned(t) / p.children.length)} Punkte je Kind im Zeitraum</p>
        )}
        {p.children.map((c) => (
          <details key={c.id} className="border-t py-2">
            <summary className="cursor-pointer py-1">
              <strong>{c.name}</strong> · {earned(c)} verdient · {c.spent} ausgegeben
            </summary>
            <div className="p-3 bg-family-surface2 rounded-xl">
              <Sources t={c} />
              <p className="mt-2">Ø {number(earned(c) / p.days)} Pkt. pro Tag</p>
              <p>
                Erstattungen {signed(c.refunds)} · Korrekturen und Sonstiges {signed(c.corrections)}
              </p>
              <p className="font-semibold">
                {c.free} frei · {c.reserved} reserviert · {c.balance} gesamt
              </p>
            </div>
          </details>
        ))}
      </div>
      <div>
        <h3 className="text-base font-bold">Eingelöste Belohnungen · {count}</h3>
        {!p.rewards.length && <p>Keine Buchungen im Zeitraum.</p>}
        {p.rewards.map((w) => (
          <div key={w.title} className="border-t py-2">
            <div className={row}>
              <b>
                {w.count} × {w.title}
              </b>
              <span>{w.points} Pkt. netto</span>
            </div>
            {!!w.returned && <p>{w.returned} × erstattet</p>}
          </div>
        ))}
        <p className="text-family-text2 mt-2">
          Gemeinsame Wünsche zählen einmal. Die Punkte enthalten nur die Kinderanteile abzüglich Erstattungen.
          Es gilt der Buchungstag.
        </p>
        {report.undated && (
          <p className="mt-2">
            Frühere, vollständig von Eltern finanzierte Wünsche ohne Datum fehlen in der Zählung.
          </p>
        )}
      </div>
    </section>
  );
}
