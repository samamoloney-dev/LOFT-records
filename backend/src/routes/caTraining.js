const express = require('express');
const { z } = require('zod');
const pool = require('../../db/pool');
const { rowToCamel } = require('../../db/serialize');
const { requireAuth } = require('../middleware/auth');
const { canAccessTraineeRecord, canEditFlight, isAdmin, requireRole, FLIGHT_CREATOR_ROLES } = require('../middleware/roles');
const { logAction } = require('../lib/audit');
const { localDateString } = require('../lib/currency');
const { REQUIRED_FLIGHTS, headingsFor, loadCaRecord } = require('../lib/caLineTraining');

const router = express.Router();

router.use(requireAuth);

async function findTrainee(id) {
  if (!z.string().uuid().safeParse(id).success) return null;
  const { rows } = await pool.query('SELECT * FROM trainees WHERE id = $1', [id]);
  return rows[0] ? rowToCamel(rows[0]) : null;
}

// The cabin attendant trainee, if this user may see their record; otherwise the
// response has been sent.
async function caTrainee(req, res, id) {
  const trainee = await findTrainee(id);
  if (!trainee || trainee.type !== 'CABIN_ATTENDANT') {
    res.status(404).json({ error: 'Not found' });
    return null;
  }
  if (!canAccessTraineeRecord(req.user, trainee) || (trainee.archived && !isAdmin(req.user))) {
    res.status(403).json({ error: 'Forbidden' });
    return null;
  }
  return trainee;
}

// Whoever is filling the record in may be catching up for the trainer who
// actually did it. The name is always read from that staff record.
async function resolveSigner(req, userId) {
  if (!userId) return { id: req.user.id, name: req.user.name, role: req.user.role };
  const { rows } = await pool.query('SELECT id, name, role FROM users WHERE id = $1', [userId]);
  return rows[0] || null;
}

router.get('/trainee/:traineeId', async (req, res) => {
  const trainee = await caTrainee(req, res, req.params.traineeId);
  if (!trainee) return;
  res.json(await loadCaRecord(trainee));
});

// One flight's duty sheet. Only what is sent changes, so two quick ticks can't
// undo each other.
const sheetSchema = z.object({
  ticks: z.record(z.string(), z.boolean()).optional(),
  comments: z.record(z.string(), z.string().max(4000)).optional(),
  required: z.record(z.string(), z.boolean()).optional(),
  loftNo: z.number().int().min(1).max(999).optional(),
  period: z.enum(['AM', 'PM']).nullable().optional(),
  trainerId: z.string().uuid().optional(),
});

router.put('/flight/:flightId', async (req, res) => {
  if (!z.string().uuid().safeParse(req.params.flightId).success) return res.status(404).json({ error: 'Not found' });
  const parsed = sheetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const d = parsed.data;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const stop = async (status, error) => {
      await client.query('ROLLBACK');
      res.status(status).json({ error });
    };
    const { rows } = await client.query(
      `SELECT f.*, t.fleet AS trainee_fleet, t.type AS trainee_type
       FROM flights f JOIN trainees t ON t.id = f.trainee_id WHERE f.id = $1 FOR UPDATE OF f`,
      [req.params.flightId],
    );
    const flight = rows[0] ? rowToCamel(rows[0]) : null;
    if (!flight || flight.traineeType !== 'CABIN_ATTENDANT') return await stop(404, 'Not found');
    if (!canEditFlight(req.user, flight)) return await stop(403, 'Forbidden');
    if (flight.locked) return await stop(409, 'Flight is locked and cannot be edited');

    const sheet = { ticks: {}, comments: {}, required: {}, ...(flight.caSheet || {}) };
    const headings = headingsFor(flight.traineeFleet);
    const requiredKeys = (REQUIRED_FLIGHTS[flight.traineeFleet] || []).filter((r) => !r.fromAircraft).map((r) => r.key);
    for (const [key, value] of Object.entries(d.ticks || {})) {
      if (!headings[key]) return await stop(400, `Unknown heading "${key}"`);
      if (value) sheet.ticks[key] = true; else delete sheet.ticks[key];
    }
    for (const [key, value] of Object.entries(d.comments || {})) {
      if (!headings[key]) return await stop(400, `Unknown heading "${key}"`);
      if (value.trim()) sheet.comments[key] = value; else delete sheet.comments[key];
    }
    for (const [key, value] of Object.entries(d.required || {})) {
      if (!requiredKeys.includes(key)) return await stop(400, `Unknown required flight "${key}"`);
      if (value) sheet.required[key] = true; else delete sheet.required[key];
    }
    if (d.loftNo !== undefined) sheet.loftNo = d.loftNo;
    if (d.period !== undefined) sheet.period = d.period;

    await client.query('UPDATE flights SET ca_sheet = $2 WHERE id = $1', [flight.id, JSON.stringify(sheet)]);

    // The In-Flight Trainer is whoever the flight belongs to (and whose PIN
    // signs it). Admins can set it when entering a flight for someone else.
    if (d.trainerId && d.trainerId !== flight.trainingCaptainId) {
      if (!isAdmin(req.user)) return await stop(403, 'Only an admin can change the trainer on a flight');
      if (flight.assessorSignature) return await stop(409, 'The trainer has already signed this flight');
      const trainer = await resolveSigner(req, d.trainerId);
      if (!trainer || !FLIGHT_CREATOR_ROLES.includes(trainer.role)) return await stop(400, 'Unknown trainer');
      await client.query(
        'UPDATE flights SET training_captain_id = $2, training_captain_name = $3, training_captain_role = $4 WHERE id = $1',
        [flight.id, trainer.id, trainer.name, trainer.role],
      );
    }
    await client.query('COMMIT');
    await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'flights', targetId: flight.id });
    const { rows: updated } = await pool.query('SELECT * FROM flights WHERE id = $1', [flight.id]);
    res.json(rowToCamel(updated[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

const discussionSchema = z.object({
  result: z.enum(['SATISFACTORY', 'UNSATISFACTORY', 'NA']).nullable().optional(),
  comment: z.string().max(4000).nullable().optional(),
  signedOffBy: z.string().uuid().optional(),
  // When the answer was really given. A phone that was offline sends this when
  // it reconnects; see below for how far it is trusted.
  answeredAt: z.iso.datetime().optional(),
});

router.put('/trainee/:traineeId/discussion/:itemId', requireRole(...FLIGHT_CREATOR_ROLES), async (req, res) => {
  const trainee = await caTrainee(req, res, req.params.traineeId);
  if (!trainee) return;
  const parsed = discussionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const d = parsed.data;

  if (!z.string().uuid().safeParse(req.params.itemId).success) return res.status(404).json({ error: 'Not found' });
  const { rows: itemRows } = await pool.query(
    `SELECT id, description FROM syllabus_items WHERE id = $1 AND fleet = $2 AND section = 'DISCUSSION'`,
    [req.params.itemId, trainee.fleet],
  );
  if (itemRows.length === 0) return res.status(404).json({ error: 'Not found' });
  const signer = await resolveSigner(req, d.signedOffBy);
  if (!signer) return res.status(400).json({ error: 'Unknown trainer' });

  // A new answer records today and who gave it; a comment on its own leaves the
  // date and initials alone.
  const hasResult = d.result !== undefined;
  const hasComment = d.comment !== undefined;
  // The date of an answer filled in without signal is the day it was given, not
  // the day it reached the server. A phone's clock can be wrong, so it is never
  // allowed to put a date in the future (or later than the server's own), and
  // the audit log says the entry came in late.
  const now = new Date();
  const claimed = d.answeredAt ? new Date(d.answeredAt) : null;
  const answeredAt = claimed && claimed < now ? claimed : now;
  const lateEntry = claimed && now - claimed > 5 * 60 * 1000;
  await pool.query(
    `INSERT INTO syllabus_progress (trainee_id, syllabus_item_id, result, comment, completed_at, signed_off_by, signed_off_by_name)
     VALUES ($1, $2, $3::text, $4, CASE WHEN $3::text IS NULL THEN NULL ELSE $9::timestamptz END,
             CASE WHEN $3::text IS NULL THEN NULL ELSE $5::uuid END, CASE WHEN $3::text IS NULL THEN NULL ELSE $6 END)
     ON CONFLICT (trainee_id, syllabus_item_id) DO UPDATE SET
       result = CASE WHEN $7 THEN $3::text ELSE syllabus_progress.result END,
       comment = CASE WHEN $8 THEN $4 ELSE syllabus_progress.comment END,
       completed_at = CASE WHEN NOT $7 THEN syllabus_progress.completed_at WHEN $3::text IS NULL THEN NULL ELSE $9::timestamptz END,
       signed_off_by = CASE WHEN NOT $7 THEN syllabus_progress.signed_off_by WHEN $3::text IS NULL THEN NULL ELSE $5::uuid END,
       signed_off_by_name = CASE WHEN NOT $7 THEN syllabus_progress.signed_off_by_name WHEN $3::text IS NULL THEN NULL ELSE $6 END`,
    [trainee.id, req.params.itemId, d.result ?? null, d.comment?.trim() ? d.comment : null, signer.id, signer.name, hasResult, hasComment, answeredAt.toISOString()],
  );
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'syllabus_progress', targetId: trainee.id,
    description: `Discussion list "${itemRows[0].description}" for ${trainee.firstName} ${trainee.lastName}${lateEntry ? ` (filled in offline at ${answeredAt.toISOString()}, sent later)` : ''}`,
  });
  res.json(await loadCaRecord(trainee));
});

const requiredSchema = z.object({
  key: z.string(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  signedOffBy: z.string().uuid().optional(),
});

router.post('/trainee/:traineeId/required-flights', requireRole(...FLIGHT_CREATOR_ROLES), async (req, res) => {
  const trainee = await caTrainee(req, res, req.params.traineeId);
  if (!trainee) return;
  const parsed = requiredSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { key, date, signedOffBy } = parsed.data;
  const requirement = (REQUIRED_FLIGHTS[trainee.fleet] || []).find((r) => r.key === key);
  if (!requirement) return res.status(400).json({ error: 'Unknown required flight' });
  if (Number.isNaN(new Date(date).getTime()) || date > localDateString()) return res.status(400).json({ error: 'The date must be a real date that is not in the future' });
  const signer = await resolveSigner(req, signedOffBy);
  if (!signer) return res.status(400).json({ error: 'Unknown trainer' });

  await pool.query(
    'INSERT INTO ca_required_flights (trainee_id, key, completed_date, signed_by, signed_by_name) VALUES ($1, $2, $3, $4, $5)',
    [trainee.id, key, date, signer.id, signer.name],
  );
  await logAction({
    userId: req.user.id, action: 'CREATE', targetTable: 'ca_required_flights', targetId: trainee.id,
    description: `Recorded required flight "${requirement.label}" for ${trainee.firstName} ${trainee.lastName}`,
  });
  res.status(201).json(await loadCaRecord(trainee));
});

router.delete('/trainee/:traineeId/required-flights/:id', requireRole(...FLIGHT_CREATOR_ROLES), async (req, res) => {
  const trainee = await caTrainee(req, res, req.params.traineeId);
  if (!trainee) return;
  if (!z.string().uuid().safeParse(req.params.id).success) return res.status(404).json({ error: 'Not found' });
  const { rowCount } = await pool.query('DELETE FROM ca_required_flights WHERE id = $1 AND trainee_id = $2', [req.params.id, trainee.id]);
  if (!rowCount) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'DELETE', targetTable: 'ca_required_flights', targetId: trainee.id,
    description: `Removed a hand-entered required flight for ${trainee.firstName} ${trainee.lastName}`,
  });
  res.json(await loadCaRecord(trainee));
});

module.exports = router;
