import { pool } from '../db/pool';
import { schoolOverview } from './schoolDays';

type Source = 'board' | 'weather' | 'calendar' | 'meals_month';
const failures = new Set<Source>();
let boardAt: string | undefined;
export function observe(source: Source, success: boolean) {
  if (success) {
    failures.delete(source);
    if (source === 'board') boardAt = new Date().toISOString();
  } else failures.add(source);
}
export const failedRead = (source: Source) => failures.has(source);

export async function systemStatus(
  active: boolean,
  pairedHere: boolean,
  pairedAnywhere: boolean,
  review?: number,
) {
  // Read only timestamps and flags. No external calls, event details or credentials.
  const [widgets, sync] = await Promise.all([
    pool.query(
      "SELECT widget_type, fetched_at, data->>'synced_at' AS synced_at FROM widget_cache WHERE widget_type IN ('weather','calendar','meals_month')",
    ),
    active
      ? pool.query(
          "SELECT p.checked_until, s.problem IS NOT NULL AS failed FROM family_shop s LEFT JOIN donetick_sync_progress p ON p.instance='family' WHERE s.singleton",
        )
      : undefined,
  ]);
  const school = schoolOverview();
  const stamp = (key: Source) => widgets.rows.find((r) => r.widget_type === key)?.fetched_at;
  const now = Date.now();
  function row(
    name: string,
    at: string | undefined,
    minutes: number,
    failed: boolean,
    info: string,
    enabled = true,
  ) {
    const age = at ? now - new Date(at).getTime() : NaN;
    const status = !enabled
      ? 'Inaktiv'
      : failed
        ? 'Prüfen'
        : !Number.isFinite(age)
          ? 'Kein Stand'
          : age > minutes * 60000
            ? 'Veraltet'
            : 'Aktuell';
    return { name, at, status, info };
  }
  const points = sync?.rows[0];
  const services = [
    row(
      'Donetick',
      boardAt,
      2,
      failedRead('board'),
      'Letzter Abruf der Tagesaufgaben seit Serverstart',
      process.env.DONETICK_ENABLED === 'true',
    ),
    row(
      'Punkte',
      points?.checked_until,
      3,
      !!points?.failed,
      !active
        ? 'Automatische Gutschrift inaktiv'
        : points?.failed
          ? review
            ? review === 1
              ? '1 Eintrag im Verlauf prüfen'
              : review + ' Einträge im Verlauf prüfen'
            : 'Abgleich offen. Bitte unter Punkte nachsehen.'
          : 'Bis zu diesem Zeitpunkt abgeglichen',
      active,
    ),
    {
      name: 'NFC',
      status: pairedHere ? 'Hier gekoppelt' : pairedAnywhere ? 'Kopplung hinterlegt' : 'Nicht gekoppelt',
      info: pairedHere
        ? 'Dieser Browser ist freigegeben.'
        : pairedAnywhere
          ? 'Für einen anderen Browser oder eine frühere Sitzung.'
          : 'Kopplung am Wanddisplay prüfen.',
    },
    // Calendar: last complete read of the source vs. age of the data shown on the displays.
    row(
      'Kalender · Abruf',
      widgets.rows.find((r) => r.widget_type === 'calendar')?.synced_at ?? undefined,
      10,
      failedRead('calendar'),
      failedRead('calendar')
        ? 'Abruf fehlgeschlagen oder unvollständig. Angezeigt wird der letzte erfolgreiche Stand.'
        : 'Letzter vollständig erfolgreicher Abruf aller Kalender (alle 2 Minuten)',
    ),
    row(
      'Kalender · Anzeige',
      stamp('calendar'),
      10,
      false,
      'Zeitpunkt des zwischengespeicherten Stands, den die Displays erhalten',
    ),
    ...(['meals_month', 'weather'] as const).map((key, i) =>
      row(
        ['Norish', 'Wetter'][i],
        stamp(key),
        15,
        failedRead(key),
        failedRead(key)
          ? 'Abruf fehlgeschlagen oder unvollständig.'
          : ['Essensplan für diesen Monat', 'Wetterdaten'][i],
      ),
    ),
    ...school.sources.map((s) =>
      row(
        s.key === 'Family'
          ? 'Familienkalender'
          : (s.key.startsWith('School') ? 'Ferien ' : 'Feiertage ') + s.key.slice(-4),
        s.updated,
        s.key === 'Family' ? 15 : 26 * 60,
        s.failed,
        s.key === 'Family' ? 'Einträge „Schulfrei“' : 'Hamburg',
      ),
    ),
  ];
  return { at: new Date(now).toISOString(), free: school.free, tomorrowFree: school.tomorrowFree, services };
}
