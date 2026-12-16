// Saving a course completion: the app works out the expiry (completion date
// plus the course's period, or the line check's date for Refresher Training)
// and someone confirms it before it is saved. See lib/coursePeriods.js.
const express = require('express');
const { z } = require('zod');
const pool = require('../../db/pool');
const { requireAuth } = require('../middleware/auth');
const { ADMIN_ROLES, requireRole, isCaOnlyRole } = require('../middleware/roles');
const { logAction } = require('../lib/audit');
const { isPlausibleDate, isFutureDate } = require('../lib/dates');
const { moduleOf } = require('../lib/humanFactors');
const { REFRESHER, describePeriod, isNewCourse, planCourse } = require('../lib/coursePeriods');
const { lineCheckDueDay } = require('./crew');

const router = express.Router();
router.use(requireAuth);
router.use(requireRole(...ADMIN_ROLES, 'CA_MANAGER'));

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isPlausibleDate, 'Check the date (and year) entered');

// The same people who can change a saved competency date (see crew.js).
const changeSavedRoles = (name) => (name === REFRESHER ? ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN'] : ['HOTC', 'HOFO']);

async function findMember(id) {
  if (!z.string().uuid().safeParse(id).success) return null;
  const { rows } = await pool.query(
    `SELECT cm.id, cm.type, cm.archived, to_char(cm.line_check_anchor_date, 'YYYY-MM-DD') AS anchor,
            COALESCE(u.name, cm.first_name || ' ' || cm.last_name) AS name
     FROM crew_members cm LEFT JOIN users u ON u.id = cm.user_id WHERE cm.id = $1`,
    [id],
  );
  return rows[0] || null;
}

async function findCourse(memberId, typeId) {
  if (!z.string().uuid().safeParse(typeId).success) return null;
  const { rows } = await pool.query(
    `SELECT ct.name, ct.valid_number, ct.valid_unit, ct.first_valid_number, ct.first_valid_unit, ct.expires_end_of_month,
            to_char(cc.completed_date, 'YYYY-MM-DD') AS completed,
            to_char(cc.due_date, 'YYYY-MM-DD') AS due,
            (cc.completed_date IS NOT NULL OR cc.due_date IS NOT NULL OR cc.planned_date IS NOT NULL) AS has_dates
     FROM competency_types ct
     LEFT JOIN crew_competencies cc ON cc.competency_type_id = ct.id AND cc.crew_member_id = $1
     WHERE ct.id = $2`,
    [memberId, typeId],
  );
  return rows[0] || null;
}

// The expiry that follows from a completion, or null if this course's expiry is
// typed by hand (or, for Human Factors, worked out by its own screen).
async function calculate(member, course, completedDate) {
  if (moduleOf(course.name)) return null;
  if (course.name === REFRESHER) {
    // Takes the line check's date. Entered before the line check is flown that
    // is the current one; it moves when the line check is completed.
    if (member.type !== 'PILOT') return null;
    const due = await lineCheckDueDay(member.id, member.anchor);
    return due ? { due, basis: 'Refresher takes the line check date. It moves on when the line check is completed.' } : null;
  }
  const plan = planCourse(course, course, completedDate);
  if (!plan) return null;
  const which = plan.first === null ? '' : plan.first ? ' (first time)' : ' (not the first time)';
  return { due: plan.due, basis: `${describePeriod(plan.period)} after completion${plan.monthEnd ? ', to the end of that month' : ''}${which}.` };
}

// Everything both routes need, or null once an error has been sent.
async function prepare(req, res, completedDate) {
  const member = await findMember(req.params.id);
  const course = member && await findCourse(member.id, req.params.typeId);
  if (!course) { res.status(404).json({ error: 'Not found' }); return null; }
  if (isCaOnlyRole(req.user) && member.type !== 'CABIN_ATTENDANT') { res.status(403).json({ error: 'Forbidden' }); return null; }
  if (member.archived) { res.status(403).json({ error: 'This crew member is archived' }); return null; }
  if (isFutureDate(completedDate)) {
    res.status(400).json({ error: 'The completed date is in the future - check the date (and year) entered' });
    return null;
  }
  const allowed = changeSavedRoles(course.name);
  if (course.has_dates && !allowed.includes(req.user.role)) {
    const names = allowed.map((r) => (r === 'FLIGHT_OPS_ADMIN' ? 'Flight Ops Admin' : r)).join(', ');
    res.status(403).json({ error: `Only ${names} can change a competency date once it has been saved` });
    return null;
  }
  return { member, course, calculation: await calculate(member, course, completedDate) };
}

router.get('/:id/competencies/:typeId/expiry', async (req, res) => {
  const parsed = z.object({ completedDate: day }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const ready = await prepare(req, res, parsed.data.completedDate);
  if (!ready) return undefined;
  const { course, calculation } = ready;
  if (!calculation) return res.json({ calculated: false });
  return res.json({
    calculated: true,
    name: course.name,
    completedDate: parsed.data.completedDate,
    currentDue: course.due,
    newDue: calculation.due,
    basis: calculation.basis,
  });
});

const saveSchema = z.object({ completedDate: day, dueDate: day, reason: z.string().trim().max(500).optional() });

router.post('/:id/competencies/:typeId/completion', async (req, res) => {
  const parsed = saveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { completedDate, dueDate, reason } = parsed.data;
  const ready = await prepare(req, res, completedDate);
  if (!ready) return undefined;
  const { member, course, calculation } = ready;
  if (!calculation) return res.status(400).json({ error: 'The expiry for this course is not calculated - type it in' });
  const changed = dueDate !== calculation.due;
  if (changed && !reason) return res.status(400).json({ error: 'Give a reason for changing a calculated date' });

  // A new course settles what was planned, and why it was overdue.
  const { rows } = await pool.query(
    `INSERT INTO crew_competencies (crew_member_id, competency_type_id, completed_date, due_date, calculated_due_date, due_override_reason)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (crew_member_id, competency_type_id) DO UPDATE SET
       completed_date = $3, due_date = $4, calculated_due_date = $5, due_override_reason = $6,
       planned_date = CASE WHEN $7 THEN NULL ELSE crew_competencies.planned_date END,
       reason = CASE WHEN $7 THEN NULL ELSE crew_competencies.reason END
     RETURNING id`,
    [member.id, req.params.typeId, completedDate, dueDate,
      changed ? calculation.due : null, changed ? reason : null, isNewCourse(course, completedDate)],
  );
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'crew_competencies', targetId: rows[0].id,
    description: `${course.name} completed ${completedDate} for ${member.name}: due ${dueDate}`
      + `${changed ? ` (calculated ${calculation.due}) - reason: ${reason}` : ''}`,
  });
  return res.json({ saved: true });
});

module.exports = router;
