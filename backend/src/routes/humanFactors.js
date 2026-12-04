// Saving a Human Factors completion: all three modules' expiry dates move
// together (see lib/humanFactors.js), and someone confirms them first.
const express = require('express');
const { z } = require('zod');
const pool = require('../../db/pool');
const { requireAuth } = require('../middleware/auth');
const { ADMIN_ROLES, requireRole, isCaOnlyRole } = require('../middleware/roles');
const { logAction } = require('../lib/audit');
const { isPlausibleDate, isFutureDate } = require('../lib/dates');
const { inTransaction } = require('../lib/plannedDates');
const { moduleOf, planHumanFactors } = require('../lib/humanFactors');

const router = express.Router();
router.use(requireAuth);
router.use(requireRole(...ADMIN_ROLES, 'CA_MANAGER'));

// The same people who can change a saved competency date (see crew.js).
const CHANGE_SAVED_ROLES = ['HOTC', 'HOFO'];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isPlausibleDate, 'Check the date (and year) entered');

async function findMember(req, res) {
  const id = z.string().uuid().safeParse(req.params.id);
  const { rows } = id.success
    ? await pool.query(
      `SELECT cm.id, cm.type, cm.archived, COALESCE(u.name, cm.first_name || ' ' || cm.last_name) AS name
       FROM crew_members cm LEFT JOIN users u ON u.id = cm.user_id WHERE cm.id = $1`,
      [id.data],
    )
    : { rows: [] };
  const member = rows[0];
  if (!member) { res.status(404).json({ error: 'Not found' }); return null; }
  if (isCaOnlyRole(req.user) && member.type !== 'CABIN_ATTENDANT') { res.status(403).json({ error: 'Forbidden' }); return null; }
  if (member.archived) { res.status(403).json({ error: 'This crew member is archived' }); return null; }
  return member;
}

// This person's Human Factors rows, saved or not yet.
async function loadModules(member) {
  const { rows } = await pool.query(
    `SELECT ct.id AS type_id, ct.name,
            to_char(cc.completed_date, 'YYYY-MM-DD') AS completed,
            to_char(cc.due_date, 'YYYY-MM-DD') AS due,
            (cc.completed_date IS NOT NULL OR cc.due_date IS NOT NULL OR cc.planned_date IS NOT NULL) AS has_dates
     FROM competency_types ct
     LEFT JOIN crew_competencies cc ON cc.competency_type_id = ct.id AND cc.crew_member_id = $1
     WHERE ct.archived = false AND (ct.applies_to IS NULL OR ct.applies_to = $2)
       AND COALESCE(cc.na, false) = false`,
    [member.id, member.type],
  );
  const modules = {};
  for (const row of rows) {
    const n = moduleOf(row.name);
    if (n) modules[n] = { typeId: row.type_id, name: row.name, completed: row.completed, due: row.due, hasDates: row.has_dates };
  }
  return modules;
}

// Everything both routes need, or null once an error has been sent.
async function prepare(req, res, input) {
  const member = await findMember(req, res);
  if (!member) return null;
  if (isFutureDate(input.completedDate)) {
    res.status(400).json({ error: 'The completed date is in the future - check the date (and year) entered' });
    return null;
  }
  const modules = await loadModules(member);
  const module = Number(Object.keys(modules).find((n) => modules[n].typeId === input.competencyTypeId));
  if (!module) { res.status(400).json({ error: 'That is not one of the Human Factors modules' }); return null; }
  if (Object.values(modules).some((m) => m.hasDates) && !CHANGE_SAVED_ROLES.includes(req.user.role)) {
    res.status(403).json({ error: 'Only HOTC, HOFO can change a competency date once it has been saved' });
    return null;
  }
  return { member, modules, module, plan: planHumanFactors(modules, module, input.completedDate) };
}

const previewSchema = z.object({ competencyTypeId: z.string().uuid(), completedDate: day });

router.get('/:id/human-factors', async (req, res) => {
  const parsed = previewSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const ready = await prepare(req, res, parsed.data);
  if (!ready) return undefined;
  const { modules, module, plan } = ready;
  return res.json({
    module: modules[module].name,
    completedDate: parsed.data.completedDate,
    rows: Object.keys(modules).map(Number).sort().map((n) => ({
      competencyTypeId: modules[n].typeId,
      name: modules[n].name,
      currentDue: modules[n].due,
      newDue: plan.dues[n],
    })),
    outOfOrder: plan.outOfOrder && { name: modules[plan.outOfOrder.module].name, due: plan.outOfOrder.due },
    newerOnFile: plan.olderThanLatest ? { name: modules[plan.latest.module].name, date: plan.latest.date } : null,
    correction: plan.correction,
  });
});

const saveSchema = previewSchema.extend({
  dueDates: z.record(z.string().uuid(), day),
  reason: z.string().trim().max(500).optional(),
  checkedOutOfOrder: z.boolean().optional(),
});

router.post('/:id/human-factors', async (req, res) => {
  const parsed = saveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const ready = await prepare(req, res, parsed.data);
  if (!ready) return undefined;
  const { member, modules, module, plan } = ready;
  const { completedDate, dueDates, reason, checkedOutOfOrder } = parsed.data;

  if (plan.outOfOrder && !checkedOutOfOrder) {
    return res.status(409).json({ error: `${modules[plan.outOfOrder.module].name} is the one due - check which module was done before saving` });
  }
  const numbers = Object.keys(modules).map(Number).sort();
  if (numbers.some((n) => !dueDates[modules[n].typeId])) return res.status(400).json({ error: 'Every module needs an expiry date' });
  const changed = numbers.filter((n) => dueDates[modules[n].typeId] !== plan.dues[n]);
  if (changed.length > 0 && !reason) return res.status(400).json({ error: 'Give a reason for changing a calculated date' });

  // A new course settles what was planned, and why it was overdue.
  const newCourse = !plan.correction && !plan.olderThanLatest;
  await inTransaction(async (client) => {
    for (const n of numbers) {
      const isDone = n === module;
      const overridden = changed.includes(n);
      await client.query(
        `INSERT INTO crew_competencies (crew_member_id, competency_type_id, completed_date, due_date, calculated_due_date, due_override_reason)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (crew_member_id, competency_type_id) DO UPDATE SET
           completed_date = CASE WHEN $7 THEN $3::date ELSE crew_competencies.completed_date END,
           due_date = $4, calculated_due_date = $5, due_override_reason = $6,
           planned_date = CASE WHEN $8 THEN NULL ELSE crew_competencies.planned_date END,
           reason = CASE WHEN $8 THEN NULL ELSE crew_competencies.reason END`,
        [member.id, modules[n].typeId, isDone ? completedDate : null, dueDates[modules[n].typeId],
          overridden ? plan.dues[n] : null, overridden ? reason : null, isDone, isDone && newCourse],
      );
    }
  });

  const summary = numbers.map((n) => {
    const saved = dueDates[modules[n].typeId];
    return `${modules[n].name} due ${saved}${changed.includes(n) ? ` (calculated ${plan.dues[n]})` : ''}`;
  }).join('; ');
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'crew_members', targetId: member.id,
    description: `${modules[module].name} completed ${completedDate} for ${member.name}: ${summary}`
      + `${plan.outOfOrder ? ' - confirmed although done out of order' : ''}${changed.length ? ` - reason: ${reason}` : ''}`,
  });
  return res.json({ saved: true });
});

module.exports = router;
