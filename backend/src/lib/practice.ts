import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { SyncError } from './donetick';
import { formatDateInAppTz, getDayOfWeek } from '../utils/date';

type DB = Pick<PoolClient, 'query'>;
type Child = { id: string; name: string };
type Round = { owner: string; id: string; kind: string; until: string };
type Step = {
  id: string;
  owner: string;
  round_id: string;
  day: string;
  slot: number;
  points: number;
  confirmed: boolean;
};
type Choice = { title: string; description: string; slots: string[]; days: number[]; points: number };

const choices: Record<string, Choice> = {
  pause: {
    title: 'Ich mache meine Pause',
    description: 'Ich unterbreche mein Spiel für meine Pause. Hilfe ist erlaubt. Jeder Versuch zählt.',
    slots: ['Nach dem Heimkommen', 'Vor dem Schlafengehen'],
    days: [],
    points: 1,
  },
  focus: {
    title: 'Ich bleibe bei einer Sache',
    description: 'Ich mache meine kleine Aufgabe fertig und hake sie erst danach ab.',
    slots: ['Eine Aufgabe ohne Punkte'],
    days: [],
    points: 1,
  },
  music: {
    title: 'Ich fange selbst an',
    description: 'Ich packe meine Geige selbst aus und fange an. Mittwochs, freitags und sonntags.',
    slots: ['Selbst angefangen'],
    days: [3, 5, 0],
    points: 0,
  },
  plan: {
    title: 'Ich plane meine Woche',
    description: 'Am Sonntag wähle ich einen Termin und überlege, wann ich mich vorbereite.',
    slots: ['Meine Woche geplant'],
    days: [0],
    points: 0,
  },
};

export const practiceSchema = `
CREATE TABLE IF NOT EXISTS practice_rounds(
 owner text PRIMARY KEY, id uuid UNIQUE NOT NULL, kind text NOT NULL, until date NOT NULL);
CREATE TABLE IF NOT EXISTS practice_steps(
 id uuid PRIMARY KEY, owner text NOT NULL, round_id uuid NOT NULL, day date NOT NULL,
 slot integer NOT NULL, points integer NOT NULL, confirmed boolean NOT NULL,
 UNIQUE(owner, day, slot));`;

// Keep unresolved one-point requests without the expired goal. The ledger contains only an opaque ID.
export async function cleanPractice(db: DB, day = formatDateInAppTz(new Date())) {
  await db.query('DELETE FROM practice_rounds WHERE until < $1', [day]);
  await db.query(
    `DELETE FROM practice_steps s WHERE confirmed AND day < $1
 AND NOT EXISTS (SELECT 1 FROM practice_rounds r WHERE r.id=s.round_id AND r.until >= $1)`,
    [day],
  );
}
function allowed(condition: unknown): asserts condition {
  if (!condition) throw new SyncError('Bitte neu laden und die Auswahl prüfen.');
}
function endDate(day: string, days: number) {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return formatDateInAppTz(d);
}
const scheduled = (c: Choice, day: string) => !c.days.length || c.days.includes(getDayOfWeek(day));
export async function practiceView(
  db: DB,
  children: Child[],
  child?: string,
  today = formatDateInAppTz(new Date()),
) {
  const people = children.filter((c) => !child || child === c.id).map(({ id, name }) => ({ id, name }));
  allowed(!child || people.length === 1);
  const owners = people.map((c) => c.id);
  const rounds = (
    await db.query<Round>(
      "SELECT owner,id,kind,to_char(until,'YYYY-MM-DD') AS until FROM practice_rounds WHERE owner=ANY($1::text[]) AND until >= $2",
      [owners, today],
    )
  ).rows;
  const steps = (
    await db.query<Step>(
      `SELECT id,owner,round_id,to_char(day,'YYYY-MM-DD') AS day,slot,points,confirmed
 FROM practice_steps WHERE owner=ANY($1::text[]) AND (day=$2 OR NOT confirmed OR round_id=ANY($3::uuid[])) ORDER BY day,slot`,
      [owners, today, rounds.map((r) => r.id)],
    )
  ).rows;
  return {
    today,
    choices: child ? undefined : choices,
    people: people.map((person) => {
      const round = rounds.find((r) => r.owner === person.id);
      const own = steps.filter((s) => s.owner === person.id);
      const pending = child
        ? undefined
        : own
            .filter((s) => !s.confirmed)
            .map((s) => ({
              id: s.id,
              day: s.day,
              points: s.points,
              label: s.round_id === round?.id ? choices[round.kind].slots[s.slot] : 'Persönlicher Bonus',
            }));
      if (!round) return { ...person, pending };
      const choice = choices[round.kind];
      const slots = scheduled(choice, today)
        ? choice.slots.map((label, slot) => {
            const step = own.find((s) => s.day === today && s.slot === slot);
            return {
              label,
              slot,
              state: !step
                ? 'open'
                : step.round_id !== round.id
                  ? 'used'
                  : step.confirmed
                    ? 'done'
                    : 'pending',
            };
          })
        : [];
      return {
        ...person,
        pending,
        goal: {
          ...round,
          title: choice.title,
          description: choice.description,
          points: choice.points,
          slots,
          count: own.filter((s) => s.round_id === round.id && s.confirmed).length,
        },
      };
    }),
  };
}

// Serialized with other family writes by loadShop(..., true). Never accept the amount or date from the device.
export async function changePractice(
  db: DB,
  children: Child[],
  body: {
    action: string;
    owner: string;
    kind: string;
    id: string;
    slot: number;
    today: string;
    agreed: boolean;
  },
  child?: string,
  today = formatDateInAppTz(new Date()),
) {
  const owner = child ?? body.owner;
  allowed(children.some((c) => c.id === owner) && body.today === today);
  const { action, id, kind, slot } = body;
  if (action === 'confirm' || action === 'dismiss') {
    allowed(!child);
    const step = (
      await db.query<Step>(
        'SELECT * FROM practice_steps WHERE id=$1 AND owner=$2 AND NOT confirmed FOR UPDATE',
        [id, owner],
      )
    ).rows[0];
    allowed(step);
    if (action === 'confirm') {
      await db.query('INSERT INTO point_events(user_id,points,reason,external_ref) VALUES($1,$2,$3,$4)', [
        owner,
        step.points,
        'Persönlicher Bonus',
        'practice:' + step.id,
      ]);
      await db.query('UPDATE practice_steps SET confirmed=true WHERE id=$1', [id]);
    } else await db.query('DELETE FROM practice_steps WHERE id=$1', [id]);
    return;
  }
  const current = (
    await db.query<Round>(
      "SELECT id,kind,to_char(until,'YYYY-MM-DD') AS until FROM practice_rounds WHERE owner=$1 AND until >= $2 FOR UPDATE",
      [owner, today],
    )
  ).rows[0];
  if (action === 'start') {
    allowed(
      !child &&
        !current &&
        body.agreed === true &&
        typeof kind === 'string' &&
        Object.prototype.hasOwnProperty.call(choices, kind),
    );
    await db.query('DELETE FROM practice_rounds WHERE owner=$1 AND until < $2', [owner, today]);
    await db.query('INSERT INTO practice_rounds(owner,id,kind,until) VALUES($1,$2,$3,$4)', [
      owner,
      randomUUID(),
      kind,
      endDate(today, 13),
    ]);
    return;
  }
  allowed(current && current.id === id);
  if (action === 'stop') {
    await db.query('DELETE FROM practice_rounds WHERE id=$1', [id]);
    await db.query('DELETE FROM practice_steps WHERE round_id=$1 AND confirmed AND day<$2', [id, today]);
  } else if (action === 'extend') {
    allowed(!child && body.agreed === true && current.until <= endDate(today, 2));
    await db.query('UPDATE practice_rounds SET until=$1 WHERE id=$2', [endDate(current.until, 14), id]);
  } else {
    const c = choices[current.kind];
    allowed(
      action === 'try' &&
        child &&
        Number.isInteger(slot) &&
        slot >= 0 &&
        slot < c.slots.length &&
        scheduled(c, today),
    );
    const result = await db.query(
      'INSERT INTO practice_steps(id,owner,round_id,day,slot,points,confirmed) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id',
      [randomUUID(), owner, id, today, slot, c.points, c.points === 0],
    );
    allowed(result.rows.length);
  }
}
