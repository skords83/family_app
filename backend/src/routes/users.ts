import { getTodayInAppTz } from '../utils/date';
import { Router, Request, Response } from 'express';
import { pool } from '../db/pool';
import { verifyParentAuth, hashPin } from '../lib/auth';
import { requireParentAuth } from '../middleware/auth';
import { isSchoolchild, parseSchoolProfile, schoolProfilePrefix } from '../lib/schoolStatus';

// Member colours are stored as #rrggbb; the frontend appends two-digit alpha
// suffixes to them, so only that form is accepted on write. Existing rows are
// never touched: the check runs only when a request sends a colour.
const MEMBER_COLOR = /^#[0-9a-fA-F]{6}$/;
function invalidColor(color: unknown): boolean {
  return color !== undefined && (typeof color !== 'string' || !MEMBER_COLOR.test(color));
}

export const usersRouter = Router();

// The dashboard and profiles already have their own source of task progress.
// Keep the original API shape by default for other clients.
async function readUsers(progress: boolean, id?: string) {
  const values: string[] = [];
  if (progress) values.push(getTodayInAppTz());
  if (id !== undefined) values.push(id);
  const result = await pool.query(`
    SELECT u.id, u.name, u.avatar, u.photo, u.color, u.role, u.birthdate,
      ${id === undefined ? '(u.nfc_uid IS NOT NULL) AS has_nfc,' : ''}
      COALESCE(pe.total_points, 0)::integer AS points, sc.data AS school_profile
      ${progress ? `, COALESCE(ti.tasks_total, 0)::integer AS tasks_total,
                     COALESCE(ti.tasks_done, 0)::integer AS tasks_done` : ''}
    FROM users u
    LEFT JOIN widget_cache sc ON sc.widget_type = '${schoolProfilePrefix}' || u.id::text
    LEFT JOIN (
      SELECT user_id, SUM(points) AS total_points FROM point_events GROUP BY user_id
    ) pe ON pe.user_id = u.id
    ${progress ? `LEFT JOIN (
      SELECT assigned_to, COUNT(id) AS tasks_total, COUNT(completed_at) AS tasks_done
      FROM task_instances WHERE date = $1 GROUP BY assigned_to
    ) ti ON ti.assigned_to = u.id` : ''}
    ${id === undefined ? 'ORDER BY u.name ASC' : 'WHERE u.id = $' + values.length}
  `, values);
  const today = getTodayInAppTz();
  return { rows: result.rows.map(({ school_profile, ...user }) => ({
    ...user, is_schoolchild: isSchoolchild(user.role, school_profile, today),
  })) };
}

usersRouter.get('/', async (req: Request, res: Response) => {
  try {
    const result = await readUsers(req.query.progress !== '0');
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching users:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/users/nfc-uids — NFC-UIDs nur für Eltern. Die öffentliche Liste
// liefert bloß has_nfc, sonst könnte jeder im Netz die Tag-UIDs auslesen und
// einen Tag klonen.
usersRouter.get('/nfc-uids', requireParentAuth, async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(
      'SELECT id, nfc_uid FROM users WHERE nfc_uid IS NOT NULL',
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching NFC UIDs:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Parent configuration is separate from the public effective timetable flag.
usersRouter.get('/school-status', requireParentAuth, async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(`
      SELECT u.id, sc.data AS profile FROM users u
      LEFT JOIN widget_cache sc ON sc.widget_type = $1 || u.id::text
      WHERE u.role = 'child'`, [schoolProfilePrefix]);
    res.json(Object.fromEntries(result.rows.map(row => [row.id, parseSchoolProfile(row.profile)])));
  } catch (err) {
    console.error('Error fetching school status:', err);
    res.status(500).json({ error: 'Schulstatus konnte nicht geladen werden.' });
  }
});

usersRouter.put('/:id/school-status', requireParentAuth, async (req: Request, res: Response) => {
  const profile = parseSchoolProfile(req.body);
  if (!profile) return res.status(400).json({ error: 'Ungültiger Schulstatus oder Schulbeginn.' });
  try {
    const result = await pool.query(`
      INSERT INTO widget_cache (widget_type, data)
      SELECT $1 || id::text, $2::jsonb FROM users WHERE id::text = $3 AND role = 'child'
      ON CONFLICT (widget_type) DO UPDATE SET data = EXCLUDED.data, fetched_at = NOW()
      RETURNING data`, [schoolProfilePrefix, JSON.stringify(profile), req.params.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Kind nicht gefunden.' });
    res.json(result.rows[0].data);
  } catch (err) {
    console.error('Error updating school status:', err);
    res.status(500).json({ error: 'Schulstatus konnte nicht gespeichert werden.' });
  }
});

// GET /api/users/:id — single user with points + task progress
usersRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const result = await readUsers(req.query.progress !== '0', req.params.id);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error fetching user:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/users/:id/photo — upload base64 photo
usersRouter.post('/:id/photo', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { photo } = req.body as { photo?: string };

    if (!photo) {
      return res.status(400).json({ error: 'Missing photo field (base64 data URL)' });
    }

    await pool.query(
      'UPDATE users SET photo = $1 WHERE id = $2',
      [photo, id]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('Error updating photo:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/users/:id — update name / avatar / color / pin / birthdate
usersRouter.put('/:id', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { name, avatar, color, pin, birthdate, nfc_uid } = req.body as {
      name?: string;
      avatar?: string;
      color?: string;
      pin?: string;
      birthdate?: string | null;
      nfc_uid?: string | null;
    };

    if (invalidColor(color)) {
      return res.status(400).json({ error: 'color muss ein HEX-Wert im Format #RRGGBB sein' });
    }

    // PIN changes require admin_pin verification
    let hashedPin: string | undefined;
    if (pin !== undefined) {
      const adminPinInput = req.body.admin_pin as string | undefined;
      if (!adminPinInput) {
        return res.status(400).json({ error: 'admin_pin ist für PIN-Änderungen erforderlich' });
      }
      const auth = await verifyParentAuth(adminPinInput);
      if (!auth.valid) {
        return res.status(401).json({ error: 'Ungültiger Admin-PIN' });
      }
      hashedPin = await hashPin(pin);
    }

    // birthdate and nfc_uid explicitly nullable — treat null as "clear", undefined as "leave alone"
    const birthdateSql = birthdate === undefined ? null : birthdate;
    const birthdateChanged = birthdate !== undefined;
    const nfcUidSql = nfc_uid === undefined ? null : nfc_uid;
    const nfcUidChanged = nfc_uid !== undefined;

    const result = await pool.query(`
      UPDATE users
      SET
        name      = COALESCE($1, name),
        avatar    = COALESCE($2, avatar),
        color     = COALESCE($3, color),
        pin       = COALESCE($4, pin),
        birthdate = CASE WHEN $6::boolean THEN $5::date ELSE birthdate END,
        nfc_uid   = CASE WHEN $9::boolean THEN $8 ELSE nfc_uid END
      WHERE id = $7
      RETURNING id, name, avatar, photo, color, role, birthdate, nfc_uid
    `, [name, avatar, color, hashedPin ?? null, birthdateSql, birthdateChanged, id, nfcUidSql, nfcUidChanged]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating user:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/users — create new user (admin)
usersRouter.post('/', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const { name, avatar, color, pin, role, birthdate } = req.body as {
      name: string;
      avatar?: string;
      color?: string;
      pin?: string;
      role?: string;
      birthdate?: string | null;
    };

    if (!name) return res.status(400).json({ error: 'name is required' });
    if (invalidColor(color)) {
      return res.status(400).json({ error: 'color muss ein HEX-Wert im Format #RRGGBB sein' });
    }

    const pinToStore = pin ? await hashPin(pin) : null;

    const result = await pool.query(`
      WITH created AS (
        INSERT INTO users (name, avatar, color, pin, role, birthdate)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, name, avatar, photo, color, role, birthdate
      ), school_profile AS (
        INSERT INTO widget_cache (widget_type, data)
        SELECT $7 || id::text, '{"status":"not-school","start":null}'::jsonb
        FROM created WHERE role = 'child'
      )
      SELECT * FROM created
    `, [
      name,
      avatar ?? '👤',
      color ?? '#6366f1',
      pinToStore,
      role ?? 'child',
      birthdate ?? null,
      schoolProfilePrefix,
    ]);

    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Error creating user:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/users/:id — requires parent auth (JWT or PIN)
usersRouter.delete('/:id', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    await pool.query(`
      WITH removed AS (DELETE FROM users WHERE id = $1 RETURNING id)
      DELETE FROM widget_cache WHERE widget_type IN (SELECT $2 || id::text FROM removed)
    `, [id, schoolProfilePrefix]);
    res.json({ ok: true });
  } catch (err) {
    console.error('Error deleting user:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});
