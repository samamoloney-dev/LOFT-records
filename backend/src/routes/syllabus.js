const express = require('express');
const { z } = require('zod');
const pool = require('../../db/pool');
const { rowToCamel } = require('../../db/serialize');
const { requireAuth } = require('../middleware/auth');
const { canAccessTraineeRecord, requireRole, ADMIN_ROLES, FLIGHT_CREATOR_ROLES, isCaOnlyRole, isAdmin } = require('../middleware/roles');
const { logAction } = require('../lib/audit');
const { hasIncompleteGroundSchool } = require('./crew');
const { requestOrApply, applyToTable } = require('../lib/approvals');

const CA_FLEETS = ['CA_DASH_8', 'CA_FOKKER_100'];

const router = express.Router();

router.use(requireAuth);

// Matches trainees.js's own GET /:id and flights.js's assertTraineeVisible -
// an archived trainee's record (and everything hung off it: syllabus/
// discussion progress, per-flight sign-offs, phase completions) is
// admin-only once archived, not just read-only to everyone who could see
// it before. Every one of this file's trainee-scoped routes used to check
// only canAccessTraineeRecord, leaving all of this reachable for a
// non-admin who already knew the traineeId even after the trainee itself
// is hidden from them everywhere else in the app.
function canAccessTraineeRecordFull(req, trainee) {
  if (!canAccessTraineeRecord(req.user, trainee)) return false;
  if (trainee.archived && !isAdmin(req.user)) return false;
  return true;
}

// Pilot items follow the order of the paper record (sort_order, set when the
// record was transcribed); anything added since has none and comes last.
// Cabin crew keep their own ordering.
const PILOT_ORDER = 'sort_order ASC NULLS LAST, category ASC, description ASC';

function roleScopeFor(traineeRole) {
  return traineeRole === 'CAPTAIN' ? 'CAPTAIN_ONLY' : traineeRole === 'FIRST_OFFICER' ? 'FO_ONLY' : 'BOTH';
}

// Syllabus curriculum management - who gets to define what's on the syllabus
// in the first place, as opposed to /trainee/:id which is for viewing and
// ticking off progress against it. Cabin Attendant Manager can also edit
// here, but only cabin attendant fleet items, and (unless they're HOTC/
// Alternate, which nobody with this role is) every edit they make is queued
// for HOTC review/approval rather than applying immediately - see
// lib/approvals.js and content-changes.js.
// syllabusId scopes the list to one named syllabus's own LOFT Package
// bucket (see syllabi.js) - omitted/empty means the fleet's standard
// bucket (syllabus_id IS NULL).
router.get('/items', requireRole(...ADMIN_ROLES, 'CA_MANAGER'), async (req, res) => {
  const { rows } = await pool.query(
    'SELECT * FROM syllabus_items WHERE syllabus_id IS NOT DISTINCT FROM $1 AND NOT retired ORDER BY fleet ASC, section ASC, category ASC, phase ASC, sort_order ASC NULLS LAST, description ASC',
    [req.query.syllabusId || null],
  );
  const items = rows.map(rowToCamel);
  res.json(isCaOnlyRole(req.user) ? items.filter((i) => CA_FLEETS.includes(i.fleet)) : items);
});

const createItemSchema = z.object({
  fleet: z.enum(['DASH_8', 'FOKKER_100', 'METRO_23', 'CA_DASH_8', 'CA_FOKKER_100']),
  roleScope: z.enum(['CAPTAIN_ONLY', 'FO_ONLY', 'BOTH']),
  phase: z.number().int().min(1),
  category: z.string().min(1),
  section: z.enum(['SYLLABUS', 'DISCUSSION']).optional(),
  description: z.string().min(1),
  notes: z.string().optional(),
  required: z.boolean().optional(),
  syllabusId: z.string().uuid().nullable().optional(),
});

function forbiddenFleetForCaManager(req, fleet) {
  return isCaOnlyRole(req.user) && fleet && !CA_FLEETS.includes(fleet);
}

router.post('/items', requireRole(...ADMIN_ROLES, 'CA_MANAGER'), async (req, res) => {
  const parsed = createItemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  if (forbiddenFleetForCaManager(req, parsed.data.fleet)) {
    return res.status(403).json({ error: 'Cabin Attendant Manager can only add cabin attendant syllabus items' });
  }

  const data = { ...parsed.data, section: parsed.data.section ?? 'SYLLABUS', required: parsed.data.required ?? true };
  const { applied, result, pending } = await requestOrApply({
    req, tableName: 'syllabus_items', action: 'CREATE', proposedData: data,
    summary: `Add syllabus item "${data.description}"`,
    applyFn: async () => {
      const item = await applyToTable('syllabus_items', 'CREATE', null, data);
      await logAction({
        userId: req.user.id, action: 'CREATE', targetTable: 'syllabus_items', targetId: item.id,
        description: `Added syllabus item "${item.description}"`,
      });
      return item;
    },
  });
  if (applied) return res.status(201).json(result);
  await logAction({
    userId: req.user.id, action: 'CREATE', targetTable: 'content_change_requests', targetId: pending.id,
    description: `Submitted syllabus item "${data.description}" for HOTC approval`,
  });
  res.status(202).json({ pending: true, changeRequest: pending });
});

router.patch('/items/:id', requireRole(...ADMIN_ROLES, 'CA_MANAGER'), async (req, res) => {
  const parsed = createItemSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const entries = Object.entries(parsed.data);
  if (entries.length === 0) return res.status(400).json({ error: 'No fields to update' });

  const { rows: existingRows } = await pool.query('SELECT * FROM syllabus_items WHERE id = $1', [req.params.id]);
  if (existingRows.length === 0) return res.status(404).json({ error: 'Not found' });
  const existing = rowToCamel(existingRows[0]);
  if (forbiddenFleetForCaManager(req, existing.fleet) || forbiddenFleetForCaManager(req, parsed.data.fleet)) {
    return res.status(403).json({ error: 'Cabin Attendant Manager can only edit cabin attendant syllabus items' });
  }

  const { applied, result, pending } = await requestOrApply({
    req, tableName: 'syllabus_items', action: 'UPDATE', itemId: existing.id,
    proposedData: parsed.data, previousData: existing,
    summary: `Update syllabus item "${existing.description}"`,
    applyFn: async () => {
      const item = await applyToTable('syllabus_items', 'UPDATE', existing.id, parsed.data);
      await logAction({
        userId: req.user.id, action: 'UPDATE', targetTable: 'syllabus_items', targetId: item.id,
        description: `Updated syllabus item "${item.description}"`,
      });
      return item;
    },
  });
  if (applied) return res.json(result);
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'content_change_requests', targetId: pending.id,
    description: `Submitted a change to syllabus item "${existing.description}" for HOTC approval`,
  });
  res.status(202).json({ pending: true, changeRequest: pending });
});

router.delete('/items/:id', requireRole(...ADMIN_ROLES, 'CA_MANAGER'), async (req, res) => {
  const { rows: existingRows } = await pool.query('SELECT * FROM syllabus_items WHERE id = $1', [req.params.id]);
  if (existingRows.length === 0) return res.status(404).json({ error: 'Not found' });
  const existing = rowToCamel(existingRows[0]);
  if (forbiddenFleetForCaManager(req, existing.fleet)) {
    return res.status(403).json({ error: 'Cabin Attendant Manager can only delete cabin attendant syllabus items' });
  }

  const { applied, pending } = await requestOrApply({
    req, tableName: 'syllabus_items', action: 'DELETE', itemId: existing.id, previousData: existing,
    summary: `Delete syllabus item "${existing.description}"`,
    applyFn: async () => {
      await applyToTable('syllabus_items', 'DELETE', existing.id);
      await logAction({
        userId: req.user.id, action: 'DELETE', targetTable: 'syllabus_items', targetId: existing.id,
        description: `Deleted syllabus item "${existing.description}"`,
      });
    },
  });
  if (applied) return res.status(204).end();
  await logAction({
    userId: req.user.id, action: 'DELETE', targetTable: 'content_change_requests', targetId: pending.id,
    description: `Submitted deletion of syllabus item "${existing.description}" for HOTC approval`,
  });
  res.status(202).json({ pending: true, changeRequest: pending });
});

async function findTrainee(id) {
  const { rows } = await pool.query('SELECT * FROM trainees WHERE id = $1', [id]);
  return rows[0] ? rowToCamel(rows[0]) : null;
}

async function findFlight(id) {
  const { rows } = await pool.query('SELECT * FROM flights WHERE id = $1', [id]);
  return rows[0] ? rowToCamel(rows[0]) : null;
}

// Trainer comments at the subject (category) level - one box per category,
// not per individual topic. Shared by pilots and cabin crew, syllabus and
// discussion alike.
router.get('/trainee/:traineeId/category-notes', async (req, res) => {
  const trainee = await findTrainee(req.params.traineeId);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecordFull(req, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const { rows } = await pool.query('SELECT * FROM syllabus_category_notes WHERE trainee_id = $1', [trainee.id]);
  res.json(rows.map(rowToCamel));
});

const categoryNoteSchema = z.object({
  category: z.string().min(1),
  section: z.enum(['SYLLABUS', 'DISCUSSION']),
  notes: z.string().nullable().optional(),
});

router.put('/trainee/:traineeId/category-notes', async (req, res) => {
  const trainee = await findTrainee(req.params.traineeId);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecordFull(req, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const parsed = categoryNoteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { category, section, notes } = parsed.data;
  const { rows } = await pool.query(
    `INSERT INTO syllabus_category_notes (trainee_id, category, section, notes, updated_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (trainee_id, category, section) DO UPDATE SET notes = $4, updated_at = now()
     RETURNING *`,
    [trainee.id, category, section, notes ?? null],
  );
  res.json(rowToCamel(rows[0]));
});

// Cabin crew "Required Tasks" syllabus, scoped to one specific training
// flight - re-signed on every flight, unlike the trainee-level view above
// which stays a one-time list (used for Line Training Discussion, and for
// pilots' phase-gated syllabus).
router.get('/flight/:flightId', async (req, res) => {
  const flight = await findFlight(req.params.flightId);
  if (!flight) return res.status(404).json({ error: 'Not found' });
  const trainee = await findTrainee(flight.traineeId);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecordFull(req, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const scope = roleScopeFor(trainee.role);
  // Pilots progress through numbered phases (1-3), so a given flight only
  // ever covers that phase's own items - unlike cabin crew (no phases),
  // whose full required-tasks list applies to every flight the same way.
  // Always reflects the trainee's *current* phase (same as the trainee-level
  // view's outstandingForPhase), not whatever phase they were in when this
  // particular flight happened.
  const isPilot = trainee.type === 'PILOT';
  const { rows: itemRows } = await pool.query(
    `SELECT * FROM syllabus_items
     WHERE fleet = $1 AND syllabus_id IS NOT DISTINCT FROM $2 AND section = 'SYLLABUS' AND (role_scope = 'BOTH' OR role_scope = $3)
       AND ($4::int IS NULL OR phase = $4) AND NOT retired
     ORDER BY ${isPilot ? PILOT_ORDER : 'category ASC, description ASC'}`,
    [trainee.fleet, trainee.syllabusId, scope, isPilot ? trainee.phase : null],
  );

  const { rows: progressRows } = await pool.query(
    'SELECT * FROM flight_syllabus_progress WHERE flight_id = $1',
    [flight.id],
  );
  const progressByItem = new Map(progressRows.map((p) => [p.syllabus_item_id, rowToCamel(p)]));

  const annotated = itemRows.map((row) => {
    const item = rowToCamel(row);
    const p = progressByItem.get(item.id);
    return {
      ...item,
      completedAt: p ? p.completedAt : null,
      signedOffById: p ? p.signedOffById : null,
      signedOffByName: p ? p.signedOffByName : null,
    };
  });

  res.json(annotated);
});

// signedOffBy lets whoever's filling the form in (often an admin catching
// up several trainees' records at once) record which trainer actually
// conducted that specific item - a different one per item/flight is the
// whole point (per the operator's explicit request), not just whoever's
// logged in. Falls back to the logged-in user when omitted. The name is
// always resolved server-side from that staff record, never trusted from
// the client.
async function resolveSignedOffBy(req, signedOffBy) {
  if (!signedOffBy) return { id: req.user.id, name: req.user.name };
  const { rows } = await pool.query('SELECT id, name FROM users WHERE id = $1', [signedOffBy]);
  if (!rows[0]) return null;
  return { id: rows[0].id, name: rows[0].name };
}

const flightCompleteSchema = z.object({
  syllabusItemId: z.string().uuid(),
  signedOffBy: z.string().uuid().optional(),
});

router.post('/flight/:flightId/complete', async (req, res) => {
  const flight = await findFlight(req.params.flightId);
  if (!flight) return res.status(404).json({ error: 'Not found' });
  const trainee = await findTrainee(flight.traineeId);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecordFull(req, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const parsed = flightCompleteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { rows: itemRows } = await pool.query('SELECT description FROM syllabus_items WHERE id = $1', [parsed.data.syllabusItemId]);
  if (itemRows.length === 0) return res.status(404).json({ error: 'Syllabus item not found' });

  const signer = await resolveSignedOffBy(req, parsed.data.signedOffBy);
  if (!signer) return res.status(400).json({ error: 'Unknown trainer' });

  const { rows } = await pool.query(
    `INSERT INTO flight_syllabus_progress (flight_id, syllabus_item_id, completed_at, signed_off_by, signed_off_by_name)
     VALUES ($1, $2, now(), $3, $4)
     ON CONFLICT (flight_id, syllabus_item_id)
     DO UPDATE SET completed_at = now(), signed_off_by = $3, signed_off_by_name = $4
     RETURNING *`,
    [flight.id, parsed.data.syllabusItemId, signer.id, signer.name],
  );

  const progress = rowToCamel(rows[0]);
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'flight_syllabus_progress', targetId: trainee.id,
    description: `Signed off "${itemRows[0].description}" for ${trainee.firstName} ${trainee.lastName}`,
  });
  res.json(progress);
});

// Syllabus items for a fleet, annotated with the trainee's progress and
// whether each required item is still outstanding for their current phase.
router.get('/trainee/:traineeId', async (req, res) => {
  const trainee = await findTrainee(req.params.traineeId);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecordFull(req, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const scope = roleScopeFor(trainee.role);
  const { rows: itemRows } = await pool.query(
    `SELECT * FROM syllabus_items
     WHERE fleet = $1 AND syllabus_id IS NOT DISTINCT FROM $2 AND (role_scope = 'BOTH' OR role_scope = $3)
       AND (NOT retired OR EXISTS (SELECT 1 FROM syllabus_progress p WHERE p.syllabus_item_id = syllabus_items.id AND p.trainee_id = $4))
     ORDER BY section ASC, ${trainee.type === 'PILOT' ? 'phase ASC, ' + PILOT_ORDER : 'category ASC, phase ASC, sort_order ASC NULLS LAST, description ASC'}`,
    [trainee.fleet, trainee.syllabusId, scope, trainee.id],
  );

  const { rows: progressRows } = await pool.query(
    'SELECT * FROM syllabus_progress WHERE trainee_id = $1',
    [trainee.id],
  );
  const progressByItem = new Map(progressRows.map((p) => [p.syllabus_item_id, rowToCamel(p)]));

  const annotated = itemRows.map((row) => {
    const item = rowToCamel(row);
    const p = progressByItem.get(item.id);
    return {
      ...item,
      completedAt: p ? p.completedAt : null,
      signedOffById: p ? p.signedOffById : null,
      signedOffByName: p ? p.signedOffByName : null,
      outstandingForPhase: item.required && item.phase === trainee.phase && !p?.completedAt,
    };
  });

  res.json(annotated);
});

const completeSchema = z.object({
  syllabusItemId: z.string().uuid(),
  signedOffBy: z.string().uuid().optional(),
});

router.post('/trainee/:traineeId/complete', async (req, res) => {
  const trainee = await findTrainee(req.params.traineeId);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecordFull(req, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const parsed = completeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { rows: itemRows } = await pool.query('SELECT description FROM syllabus_items WHERE id = $1', [parsed.data.syllabusItemId]);
  if (itemRows.length === 0) return res.status(404).json({ error: 'Syllabus item not found' });

  const signer = await resolveSignedOffBy(req, parsed.data.signedOffBy);
  if (!signer) return res.status(400).json({ error: 'Unknown trainer' });

  const { rows } = await pool.query(
    `INSERT INTO syllabus_progress (trainee_id, syllabus_item_id, completed_at, signed_off_by, signed_off_by_name)
     VALUES ($1, $2, now(), $3, $4)
     ON CONFLICT (trainee_id, syllabus_item_id)
     DO UPDATE SET completed_at = now(), signed_off_by = $3, signed_off_by_name = $4
     RETURNING *`,
    [trainee.id, parsed.data.syllabusItemId, signer.id, signer.name],
  );

  const progress = rowToCamel(rows[0]);
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'syllabus_progress', targetId: trainee.id,
    description: `Signed off "${itemRows[0].description}" for ${trainee.firstName} ${trainee.lastName}`,
  });
  res.json(progress);
});

// Phase completion - a distinct signable event (Training Captain + Applicant
// both sign), not just "every item in the phase is ticked". Signing off
// advances the trainee to the next phase.
router.get('/trainee/:traineeId/phase-completions', async (req, res) => {
  const trainee = await findTrainee(req.params.traineeId);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecordFull(req, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const { rows } = await pool.query(
    'SELECT * FROM phase_completions WHERE trainee_id = $1 ORDER BY phase ASC',
    [trainee.id],
  );
  res.json(rows.map(rowToCamel));
});

const signatureSchema = z.object({
  trainingCaptainSignature: z.string().nullable().optional(),
  applicantSignature: z.string().nullable().optional(),
});

router.put('/trainee/:traineeId/phase-completions/:phase', requireRole(...FLIGHT_CREATOR_ROLES, 'TRAINEE'), async (req, res) => {
  const trainee = await findTrainee(req.params.traineeId);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecordFull(req, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const phase = Number(req.params.phase);
  const parsed = signatureSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  // A trainee may only sign their own record, and only their own applicant
  // signature - never the Training Captain's.
  if (req.user.role === 'TRAINEE') {
    if (req.user.trainee?.id !== trainee.id) return res.status(403).json({ error: 'Forbidden' });
    if (parsed.data.trainingCaptainSignature !== undefined) return res.status(403).json({ error: 'Forbidden' });
  }

  const d = parsed.data;
  const { rows } = await pool.query(
    `INSERT INTO phase_completions (trainee_id, phase, training_captain_signature, applicant_signature)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (trainee_id, phase) DO UPDATE SET
       training_captain_signature = COALESCE($3, phase_completions.training_captain_signature),
       applicant_signature = COALESCE($4, phase_completions.applicant_signature)
     RETURNING *`,
    [trainee.id, phase, d.trainingCaptainSignature ?? null, d.applicantSignature ?? null],
  );

  const completion = rowToCamel(rows[0]);
  await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'phase_completions', targetId: completion.id });
  res.json(completion);
});

router.post('/trainee/:traineeId/phase-completions/:phase/complete', requireRole(...FLIGHT_CREATOR_ROLES), async (req, res) => {
  const trainee = await findTrainee(req.params.traineeId);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecordFull(req, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const phase = Number(req.params.phase);
  const { rows } = await pool.query(
    'SELECT * FROM phase_completions WHERE trainee_id = $1 AND phase = $2',
    [trainee.id, phase],
  );
  const completion = rows[0] ? rowToCamel(rows[0]) : null;
  if (!completion?.trainingCaptainSignature || !completion?.applicantSignature) {
    return res.status(400).json({ error: 'Both signatures are required before completing this phase' });
  }

  // Ground school (theory/exams) must be complete before a candidate is
  // allowed to fly the aircraft at all - a phase can never be signed off
  // while required ground school is still outstanding, regardless of which
  // phase this is, since nothing about ground school changes phase to
  // phase once it's actually done.
  if (await hasIncompleteGroundSchool(trainee.id)) {
    return res.status(400).json({ error: 'Required ground school items are not yet complete - this must be done before the candidate can fly' });
  }

  // Every required syllabus/discussion item for this phase must be signed
  // off before the phase itself can be signed off.
  const scope = roleScopeFor(trainee.role);
  const { rows: outstandingRows } = await pool.query(
    `SELECT si.id FROM syllabus_items si
     LEFT JOIN syllabus_progress sp ON sp.syllabus_item_id = si.id AND sp.trainee_id = $1
     WHERE si.fleet = $2 AND si.syllabus_id IS NOT DISTINCT FROM $3 AND (si.role_scope = 'BOTH' OR si.role_scope = $4)
       AND si.phase = $5 AND si.required = true AND sp.completed_at IS NULL AND NOT si.retired`,
    [trainee.id, trainee.fleet, trainee.syllabusId, scope, phase],
  );
  if (outstandingRows.length > 0) {
    return res.status(400).json({ error: `${outstandingRows.length} required item(s) for this phase are not yet signed off` });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: updatedRows } = await client.query(
      'UPDATE phase_completions SET completed_at = now() WHERE id = $1 RETURNING *',
      [completion.id],
    );
    if (trainee.phase <= phase) {
      await client.query('UPDATE trainees SET phase = $1 WHERE id = $2', [phase + 1, trainee.id]);
    }
    await client.query('COMMIT');
    await logAction({
      userId: req.user.id, action: 'COMPLETE', targetTable: 'phase_completions', targetId: trainee.id,
      description: `Completed Phase ${phase} for ${trainee.firstName} ${trainee.lastName}`,
    });
    res.json(rowToCamel(updatedRows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

module.exports = router;
