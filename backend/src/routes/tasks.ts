import { boardEnabled } from '../lib/donetickBoard';
import { Router, Request, Response } from 'express';
import { pool } from '../db/pool';
import { randomUUID as uuidv4 } from 'node:crypto';
import { emitSSE } from '../sse';
import {
  generateDailyTasks,
  ensureTodayTasksGenerated,
  recurrenceMatchesDate,
} from '../jobs/generateDailyTasks';
import { getTodayInAppTz, pgDateToStr } from '../utils/date';
import { verifyParentAuth } from '../lib/auth';
import { requireParentAuth, generateParentToken } from '../middleware/auth';
import { pinAttemptLimiter } from '../middleware/rateLimit';

export const tasksRouter = Router();

/**
 * Normalise assigned_to coming from DB (JSONB) or request body.
 * Always returns string[] | null.
 *   null / undefined / []  → null  (means "all users")
 *   "uuid"                 → ["uuid"]   (legacy single value)
 *   ["uuid1","uuid2"]      → ["uuid1","uuid2"]
 */
function normaliseAssignedTo(value: unknown): string[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.length > 0 ? value.map(String) : null;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.length > 0 ? parsed.map(String) : null;
    } catch {}
    return [value]; // plain UUID string
  }
  return null;
}

/**
 * Extract a single UUID string from assigned_to.
 * task_instances.assigned_to is a scalar UUID column (not JSONB),
 * but after joining through task_templates it can occasionally arrive
 * as a JS array if pg deserialises it unexpectedly.
 * Always use this helper before writing to point_events.user_id.
 */
function extractUserId(value: unknown): string {
  if (Array.isArray(value)) return String(value[0]);
  return String(value);
}

/**
 * Clean up today's stale uncompleted task_instances for a template, so that
 * a subsequent generateDailyTasks() run can rebuild them correctly.
 *
 * This is the bit that's missing in generateDailyTasks itself: it only ever
 * INSERTs, never DELETEs. So when a template is edited in a way that should
 * change today's instance set, the old instances would otherwise linger and
 * the bug "Aufgabe wird angezeigt obwohl Kind/Tag gar nicht dran ist"
 * appears.
 *
 * Rules (checked in order):
 *  1. Today no longer matches the recurrence pattern (e.g. changed from
 *     "weekly" / Monday → "biweekly:sat", or out of valid_from/until range)
 *      → Delete ALL today's uncompleted instances. generateDailyTasks won't
 *        recreate them.
 *  2. Rotation active + effective pool > 1
 *      → Delete ALL today's uncompleted instances. generateDailyTasks picks
 *        one rotation winner.
 *  3. Rotation off + specific pool (assigned_to is an explicit list)
 *      → Delete only uncompleted instances for users no longer in the pool.
 *  4. Otherwise (assigned_to = null = "all users", rotation off, today matches)
 *      → Nothing to clean. All users should have an instance.
 *
 * Completed instances are NEVER touched — they're historical record and
 * also feed the rotation fairness calculation.
 *
 * 'once' templates aren't handled here (caller skips the call). They have
 * stateful semantics (depends on existing instances) and don't fit this
 * cleanup pattern.
 */
async function cleanupStaleInstancesForToday(template: {
  id: string;
  recurrence: string;
  assigned_to: string[] | null;
  rotation: boolean;
  valid_from: unknown;
  valid_until: unknown;
}): Promise<void> {
  const today = getTodayInAppTz();
  const { id, recurrence, assigned_to, rotation, valid_from, valid_until } = template;

  // Rule 1: today doesn't match recurrence (or moved out of valid range).
  // Skip for 'once' — its semantics are stateful and handled elsewhere.
  if (recurrence !== 'once') {
    const matches = recurrenceMatchesDate(recurrence, today, valid_from, valid_until);
    if (!matches) {
      const del = await pool.query(`
        DELETE FROM task_instances
        WHERE template_id = $1
          AND date = $2
          AND completed_at IS NULL
      `, [id, today]);
      if (del.rowCount && del.rowCount > 0) {
        console.log(
          `[tasks] Recurrence cleanup: removed ${del.rowCount} uncompleted ` +
          `instance(s) for template ${id} on ${today} ` +
          `(today no longer matches recurrence "${recurrence}")`
        );
      }
      return;
    }
  }

  // Effective pool size: explicit list length, or all users when null.
  let effectivePoolSize: number;
  if (assigned_to === null) {
    const ucnt = await pool.query(`SELECT COUNT(*)::int AS cnt FROM users`);
    effectivePoolSize = ucnt.rows[0].cnt;
  } else {
    effectivePoolSize = assigned_to.length;
  }

  if (rotation && effectivePoolSize > 1) {
    // Rule 2: rotation — only one instance should exist for today.
    const del = await pool.query(`
      DELETE FROM task_instances
      WHERE template_id = $1
        AND date = $2
        AND completed_at IS NULL
    `, [id, today]);
    if (del.rowCount && del.rowCount > 0) {
      console.log(
        `[tasks] Rotation cleanup: removed ${del.rowCount} stale uncompleted ` +
        `instance(s) for template ${id} on ${today}`
      );
    }
  } else if (assigned_to !== null) {
    // Rule 3: specific pool without rotation — prune users no longer assigned.
    const del = await pool.query(`
      DELETE FROM task_instances
      WHERE template_id = $1
        AND date = $2
        AND completed_at IS NULL
        AND NOT (assigned_to = ANY($3::uuid[]))
    `, [id, today, assigned_to]);
    if (del.rowCount && del.rowCount > 0) {
      console.log(
        `[tasks] Assignment cleanup: removed ${del.rowCount} stale instance(s) ` +
        `for users no longer assigned to template ${id} on ${today}`
      );
    }
  }
  // else: rule 4 — assigned_to=null (all users), rotation off → nothing to prune.
}

// GET /api/tasks/today - return task_instances for today, joined with template
tasksRouter.get('/today', async (_req: Request, res: Response) => {
  try {
    // Self-heal: if cron was missed / failed, generate now.
    // Memoised per date — no DB cost once today is covered.
    await ensureTodayTasksGenerated();

    const today = getTodayInAppTz();
    const result = await pool.query(`
      SELECT
        ti.id,
        ti.template_id,
        ti.assigned_to,
        ti.date,
        ti.completed_at,
        ti.completed_by,
        ti.approved_at,
        ti.approved_by,
        tt.title,
        tt.points,
        tt.due_time,
        tt.available_from,
        tt.requires_approval,
        tt.icon,
        tt.category,
        u.name AS assigned_to_name,
        u.avatar AS assigned_to_avatar,
        u.color AS assigned_to_color
      FROM task_instances ti
      JOIN task_templates tt ON ti.template_id = tt.id
      JOIN users u ON ti.assigned_to = u.id
      WHERE ti.date = $1
      ORDER BY tt.available_from ASC NULLS FIRST, tt.due_time ASC NULLS LAST, tt.title ASC
    `, [today]);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching today tasks:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/tasks/instances/pending-approval - all completed but not yet approved instances
// IMPORTANT: must be registered before /:id/... routes to prevent Express matching
// "pending-approval" as :id
tasksRouter.get('/instances/pending-approval', async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(`
      SELECT
        ti.id,
        ti.template_id,
        ti.assigned_to,
        ti.date,
        ti.completed_at,
        tt.title,
        tt.points,
        tt.icon,
        u.name        AS user_name,
        u.avatar      AS user_avatar,
        u.photo       AS user_photo,
        u.color       AS user_color
      FROM task_instances ti
      JOIN task_templates tt ON ti.template_id = tt.id
      JOIN users u           ON ti.assigned_to  = u.id
      WHERE ti.completed_at IS NOT NULL
        AND ti.approved_at  IS NULL
        AND tt.requires_approval = true
      ORDER BY ti.completed_at ASC
    `);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching pending approvals:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/tasks/instances/completed-today - all completed instances for today
// Used by the admin "Rückgängig" UI to show tasks that can be reversed.
// IMPORTANT: must be registered before /:id/... routes.
tasksRouter.get('/instances/completed-today', async (_req: Request, res: Response) => {
  try {
    const today = getTodayInAppTz();
    const result = await pool.query(`
      SELECT
        ti.id,
        ti.template_id,
        ti.assigned_to,
        ti.date,
        ti.completed_at,
        ti.approved_at,
        tt.title,
        tt.points,
        tt.icon,
        tt.requires_approval,
        u.name        AS user_name,
        u.avatar      AS user_avatar,
        u.photo       AS user_photo,
        u.color       AS user_color
      FROM task_instances ti
      JOIN task_templates tt ON ti.template_id = tt.id
      JOIN users u           ON ti.assigned_to  = u.id
      WHERE ti.date = $1
        AND ti.completed_at IS NOT NULL
      ORDER BY u.name ASC, ti.completed_at DESC
    `, [today]);
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching completed-today:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/tasks/instances?user_id=<id>&from=YYYY-MM-DD&to=YYYY-MM-DD
// Per-day completion summary for WeekStreak and history views.
tasksRouter.get('/instances', async (req: Request, res: Response) => {
  try {
    const { user_id, from, to } = req.query as { user_id?: string; from?: string; to?: string };

    if (!user_id || !from || !to) {
      return res.status(400).json({ error: 'user_id, from, and to are required' });
    }

    const result = await pool.query<{ date: string; total: number; done: number }>(`
      SELECT
        ti.date::text AS date,
        COUNT(ti.id)::integer AS total,
        COUNT(ti.completed_at)::integer AS done
      FROM task_instances ti
      WHERE ti.assigned_to = $1
        AND ti.date >= $2::date
        AND ti.date <= $3::date
      GROUP BY ti.date
      ORDER BY ti.date
    `, [user_id, from, to]);

    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching task instances summary:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/tasks/verify-parent-pin - check if a parent PIN is valid (used by admin login)
// Also returns a JWT token on success so the frontend can avoid re-sending PINs.
tasksRouter.post('/verify-parent-pin', pinAttemptLimiter, async (req: Request, res: Response) => {
  try {
    const { pin } = req.body;
    if (!pin) {
      return res.status(400).json({ valid: false });
    }
    const result = await verifyParentAuth(pin);
    if (!result.valid) {
      // 401 statt 200, damit der Fehlversuch im pinAttemptLimiter zählt
      return res.set('X-Family-Auth', 'parent').status(401).json({ valid: false });
    }
    const token = generateParentToken(result.userId);
    res.json({ valid: true, ...(token ? { token } : {}), userId: result.userId ?? null });
  } catch (err) {
    console.error('Error verifying PIN:', err);
    res.status(500).json({ valid: false });
  }
});

// POST /api/tasks/:id/complete - mark task as completed (or pending if requires_approval)
tasksRouter.post('/:id/complete', async (req: Request, res: Response) => {
  try {
    if (await boardEnabled()) {
      return res.status(409).json({ error: 'Donetick ist aktiv. Bitte die Aufgaben neu laden.' });
    }
    const { id } = req.params;
    const { user_id } = req.body;

    if (!user_id) {
      return res.status(400).json({ error: 'user_id is required' });
    }

    // Get the task instance and its template
    const taskResult = await pool.query(`
      SELECT ti.*, tt.points, tt.title, tt.requires_approval
      FROM task_instances ti
      JOIN task_templates tt ON ti.template_id = tt.id
      WHERE ti.id = $1
    `, [id]);

    if (taskResult.rows.length === 0) {
      return res.status(404).json({ error: 'Task instance not found' });
    }

    const task = taskResult.rows[0];
    // assigned_to is a scalar UUID on task_instances, but extract safely
    const assignedTo = extractUserId(task.assigned_to);

    // Only the assigned user (or any user when unassigned) may complete this task
    if (task.assigned_to !== null && task.assigned_to !== user_id) {
      return res.status(403).json({ error: 'Nicht berechtigt, diesen Task abzuhaken' });
    }

    if (task.completed_at) {
      return res.status(400).json({ error: 'Task already completed' });
    }

    // Mark task as completed
    await pool.query(`
      UPDATE task_instances
      SET completed_at = NOW(), completed_by = $1
      WHERE id = $2
    `, [user_id, id]);

    // Only grant points immediately if no approval required
    if (!task.requires_approval) {
      await pool.query(`
        INSERT INTO point_events (user_id, points, reason)
        VALUES ($1, $2, $3)
      `, [assignedTo, task.points, `task:${id}`]);
      emitSSE({ type: 'task_updated', data: { task_id: id, date: task.date } });
      emitSSE({ type: 'points_updated', data: { user_id: assignedTo } });
      return res.json({ success: true, points_earned: task.points, pending_approval: false });
    }

    emitSSE({ type: 'task_updated', data: { task_id: id, date: task.date } });
    return res.json({ success: true, points_earned: 0, pending_approval: true });
  } catch (err) {
    console.error('Error completing task:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/tasks/:id/approve - parent approves a pending task (grants points)
tasksRouter.post('/:id/approve', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const parentId = req.parentAuth?.userId ?? null;

    const taskResult = await pool.query(`
      SELECT ti.*, tt.points, tt.title, tt.requires_approval
      FROM task_instances ti
      JOIN task_templates tt ON ti.template_id = tt.id
      WHERE ti.id = $1
    `, [id]);

    if (taskResult.rows.length === 0) {
      return res.status(404).json({ error: 'Task instance not found' });
    }

    const task = taskResult.rows[0];
    const assignedTo = extractUserId(task.assigned_to);

    if (!task.completed_at) {
      return res.status(400).json({ error: 'Task is not completed yet' });
    }
    if (task.approved_at) {
      return res.status(400).json({ error: 'Task already approved' });
    }

    // Mark as approved
    await pool.query(`
      UPDATE task_instances
      SET approved_at = NOW(), approved_by = $1
      WHERE id = $2
    `, [parentId, id]);

    // Now grant the points
    await pool.query(`
      INSERT INTO point_events (user_id, points, reason)
      VALUES ($1, $2, $3)
    `, [assignedTo, task.points, `task:${id}`]);

    emitSSE({ type: 'task_updated', data: { task_id: id } });
    emitSSE({ type: 'points_updated', data: { user_id: assignedTo } });
    res.json({ success: true, points_earned: task.points });
  } catch (err) {
    console.error('Error approving task:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/tasks/:id/reject - parent rejects a pending task (resets to open)
tasksRouter.post('/:id/reject', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const taskResult = await pool.query(`
      SELECT ti.*, tt.requires_approval
      FROM task_instances ti
      JOIN task_templates tt ON ti.template_id = tt.id
      WHERE ti.id = $1
    `, [id]);

    if (taskResult.rows.length === 0) {
      return res.status(404).json({ error: 'Task instance not found' });
    }

    const task = taskResult.rows[0];

    if (!task.completed_at) {
      return res.status(400).json({ error: 'Task is not completed yet' });
    }
    if (task.approved_at) {
      return res.status(400).json({ error: 'Task already approved, use uncomplete instead' });
    }

    // Reset to open — no points were granted yet (approval pending)
    await pool.query(`
      UPDATE task_instances
      SET completed_at = NULL, completed_by = NULL
      WHERE id = $1
    `, [id]);

    emitSSE({ type: 'task_updated', data: { task_id: id, date: task.date } });
    res.json({ success: true });
  } catch (err) {
    console.error('Error rejecting task:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/tasks/:id/uncomplete - reverse completion (parent only)
tasksRouter.post('/:id/uncomplete', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const taskResult = await pool.query(`
      SELECT ti.*, tt.points, tt.title, tt.requires_approval
      FROM task_instances ti
      JOIN task_templates tt ON ti.template_id = tt.id
      WHERE ti.id = $1
    `, [id]);

    if (taskResult.rows.length === 0) {
      return res.status(404).json({ error: 'Task instance not found' });
    }

    const task = taskResult.rows[0];
    const assignedTo = extractUserId(task.assigned_to);

    if (!task.completed_at) {
      return res.status(400).json({ error: 'Task is not completed' });
    }

    // Only remove points if they were already granted
    // (no approval required → points given on complete)
    // (approval required → points given on approve, so only remove if approved)
    const pointsWereGranted = !task.requires_approval || task.approved_at;
    if (pointsWereGranted) {
      await pool.query(`
        DELETE FROM point_events
        WHERE reason = $1 AND user_id = $2
      `, [`task:${id}`, assignedTo]);
    }

    // Clear completed + approval state
    await pool.query(`
      UPDATE task_instances
      SET completed_at = NULL, completed_by = NULL, approved_at = NULL, approved_by = NULL
      WHERE id = $1
    `, [id]);

    emitSSE({ type: 'task_updated', data: { task_id: id } });
    // Notify child's page so it can show a "wurde zurückgesetzt" notification
    emitSSE({ type: 'task_uncompleted', data: { task_id: id, task_title: task.title, user_id: assignedTo } });
    if (pointsWereGranted) {
      emitSSE({ type: 'points_updated', data: { user_id: assignedTo } });
    }
    res.json({ success: true });
  } catch (err) {
    console.error('Error uncompleting task:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/tasks/templates - all templates
tasksRouter.get('/templates', async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(`
      SELECT tt.*
      FROM task_templates tt
      ORDER BY tt.title ASC
    `);

    // Normalise assigned_to + date columns to YYYY-MM-DD strings
    const rows = result.rows.map((t) => ({
      ...t,
      assigned_to: normaliseAssignedTo(t.assigned_to),
      due_date: pgDateToStr(t.due_date),
      valid_from: pgDateToStr(t.valid_from),
      valid_until: pgDateToStr(t.valid_until),
    }));

    res.json(rows);
  } catch (err) {
    console.error('Error fetching templates:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/tasks/templates - create template
tasksRouter.post('/templates', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const {
      title,
      points,
      assigned_to,
      recurrence,
      due_time,
      active,
      requires_approval,
      icon,
      category,
      due_date,
      valid_from,
      valid_until,
      rotation,
      available_from,
    } = req.body;

    if (!title || !recurrence) {
      return res.status(400).json({ error: 'title and recurrence are required' });
    }

    // Validate recurrence value. Must mirror the patterns understood by
    // recurrenceMatchesDate / generateDailyTasks. Includes biweekly:.
    const validRecurrence = /^(daily|weekly|once|weekdays:[a-z,]+|biweekly:[a-z,]+)$/.test(recurrence);
    if (!validRecurrence) {
      return res.status(400).json({ error: 'Invalid recurrence value' });
    }

    // Normalise assigned_to → JSONB array or null
    const assignedToJson = normaliseAssignedTo(assigned_to);
    const assignedToParam = assignedToJson ? JSON.stringify(assignedToJson) : null;

    const result = await pool.query(`
      INSERT INTO task_templates (
        title, points, assigned_to, recurrence, due_time, active, requires_approval,
        icon, category, due_date, valid_from, valid_until, rotation, available_from
      )
      VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      RETURNING *
    `, [
      title,
      points ?? 1,
      assignedToParam,
      recurrence,
      due_time ?? null,
      active ?? true,
      requires_approval ?? false,
      icon ?? null,
      category ?? null,
      due_date ?? null,
      valid_from ?? null,
      valid_until ?? null,
      rotation ?? false,
      available_from ?? null,
    ]);

    const createdRow = result.rows[0];
    const created = {
      ...createdRow,
      assigned_to: normaliseAssignedTo(createdRow.assigned_to),
      due_date: pgDateToStr(createdRow.due_date),
      valid_from: pgDateToStr(createdRow.valid_from),
      valid_until: pgDateToStr(createdRow.valid_until),
    };

    res.status(201).json(created);

    // For once-templates with no due_date OR due_date <= today, trigger immediate
    // instance generation so the task appears right away (no waiting for cron).
    // Fire-and-forget: the response is already sent.
    // Direct generateDailyTasks() — not ensureTodayTasksGenerated() — because we
    // want to bypass the per-day memo cache (a new template may need new rows
    // even if today was already "ensured" earlier).
    if (recurrence === 'once') {
      const today = getTodayInAppTz();
      const dueStr = pgDateToStr(createdRow.due_date);
      if (!dueStr || dueStr <= today) {
        generateDailyTasks().catch((err) =>
          console.error('[tasks] Immediate generation after create failed:', err),
        );
      }
    } else if (active !== false) {
      // For recurring templates starting today (valid_from in the past or null),
      // also trigger an immediate run so the row appears on today's list.
      const today = getTodayInAppTz();
      const fromStr = pgDateToStr(createdRow.valid_from);
      if (!fromStr || fromStr <= today) {
        generateDailyTasks().catch((err) =>
          console.error('[tasks] Immediate generation after create failed:', err),
        );
      }
    }
  } catch (err) {
    console.error('Error creating template:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PATCH /api/tasks/templates/:id - update template
tasksRouter.patch('/templates/:id', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const {
      title,
      points,
      assigned_to,
      recurrence,
      due_time,
      active,
      requires_approval,
      icon,
      category,
      due_date,
      valid_from,
      valid_until,
      rotation,
      available_from,
    } = req.body;

    const existing = await pool.query(`SELECT * FROM task_templates WHERE id = $1`, [id]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Template not found' });
    }

    const current = existing.rows[0];

    // Validate recurrence if provided
    if (recurrence !== undefined) {
      const validRecurrence = /^(daily|weekly|once|weekdays:[a-z,]+|biweekly:[a-z,]+)$/.test(recurrence);
      if (!validRecurrence) {
        return res.status(400).json({ error: 'Invalid recurrence value' });
      }
    }

    const newAssigned = assigned_to !== undefined
      ? normaliseAssignedTo(assigned_to)
      : normaliseAssignedTo(current.assigned_to);
    const assignedParam = newAssigned ? JSON.stringify(newAssigned) : null;

    const result = await pool.query(`
      UPDATE task_templates
      SET
        title = $1,
        points = $2,
        assigned_to = $3::jsonb,
        recurrence = $4,
        due_time = $5,
        active = $6,
        requires_approval = $7,
        icon = $8,
        category = $9,
        due_date = $10,
        valid_from = $11,
        valid_until = $12,
        rotation = $13,
        available_from = $14
      WHERE id = $15
      RETURNING *
    `, [
      title ?? current.title,
      points ?? current.points,
      assignedParam,
      recurrence ?? current.recurrence,
      due_time !== undefined ? due_time : current.due_time,
      active !== undefined ? active : current.active,
      requires_approval !== undefined ? requires_approval : current.requires_approval,
      icon !== undefined ? icon : current.icon,
      category !== undefined ? category : current.category,
      due_date !== undefined ? due_date : current.due_date,
      valid_from !== undefined ? valid_from : current.valid_from,
      valid_until !== undefined ? valid_until : current.valid_until,
      rotation !== undefined ? rotation : current.rotation,
      available_from !== undefined ? available_from : current.available_from,
      id,
    ]);

    const updatedRow = result.rows[0];
    res.json({
      ...updatedRow,
      assigned_to: normaliseAssignedTo(updatedRow.assigned_to),
      due_date: pgDateToStr(updatedRow.due_date),
      valid_from: pgDateToStr(updatedRow.valid_from),
      valid_until: pgDateToStr(updatedRow.valid_until),
    });

    // Cleanup + regen for today, fire-and-forget. The cleanup deals with stale
    // instances that no longer fit the new template state (recurrence change,
    // rotation toggle, pool shrink, valid_from/until shift). generateDailyTasks
    // then recreates what should be there.
    //
    // Skipped for 'once' templates — their semantics are stateful and we don't
    // want to nuke an already-generated one-off.
    if (updatedRow.active && updatedRow.recurrence !== 'once') {
      const updatedAssigned = normaliseAssignedTo(updatedRow.assigned_to);
      const updatedRotation = updatedRow.rotation === true;

      (async () => {
        try {
          await cleanupStaleInstancesForToday({
            id,
            recurrence: updatedRow.recurrence,
            assigned_to: updatedAssigned,
            rotation: updatedRotation,
            valid_from: updatedRow.valid_from,
            valid_until: updatedRow.valid_until,
          });
          await generateDailyTasks();
          emitSSE({ type: 'task_updated', data: { template_id: id } });
        } catch (err) {
          console.error('[tasks] Cleanup + regen after patch failed:', err);
        }
      })();
    } else if (updatedRow.active && updatedRow.recurrence === 'once') {
      // 'once' path: just trigger generation if today matches due_date or none set.
      const today = getTodayInAppTz();
      const dueStr = pgDateToStr(updatedRow.due_date);
      if (!dueStr || dueStr <= today) {
        generateDailyTasks().catch((err) =>
          console.error('[tasks] Immediate generation after patch failed:', err),
        );
      }
    }
  } catch (err) {
    console.error('Error updating template:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/tasks/templates/:id - delete template + all its instances
tasksRouter.delete('/templates/:id', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const existing = await pool.query(`SELECT id FROM task_templates WHERE id = $1`, [id]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Template not found' });
    }

    // Instances are deleted via ON DELETE CASCADE
    await pool.query(`DELETE FROM task_templates WHERE id = $1`, [id]);

    emitSSE({ type: 'task_updated', data: { template_id: id, deleted: true } });
    res.json({ success: true });
  } catch (err) {
    console.error('Error deleting template:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/tasks/instances - create one-off instance (ad-hoc, not via template generation)
tasksRouter.post('/instances', requireParentAuth, async (req: Request, res: Response) => {
  try {
    const { template_id, assigned_to, date } = req.body;

    if (!template_id || !assigned_to || !date) {
      return res.status(400).json({ error: 'template_id, assigned_to, and date are required' });
    }

    // Check if instance already exists
    const existing = await pool.query(`
      SELECT id FROM task_instances
      WHERE template_id = $1 AND assigned_to = $2 AND date = $3
    `, [template_id, assigned_to, date]);

    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'Instance already exists for this date' });
    }

    const result = await pool.query(`
      INSERT INTO task_instances (template_id, assigned_to, date)
      VALUES ($1, $2, $3)
      RETURNING *
    `, [template_id, assigned_to, date]);

    emitSSE({ type: 'task_updated', data: { task_id: result.rows[0].id } });
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Error creating task instance:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});