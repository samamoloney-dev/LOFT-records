// Training Coordinator, ground courses: suggested session dates for Emergency
// Procedures, Smoke & Fire and F100 Slide. The rules are in lib/groundPlanner.js.
// Suggestions change nothing. Accepting a session puts its date in each person's
// planned date box; removing it takes back only the dates it put there.
const express = require('express');
const { z } = require('zod');
const pool = require('../../db/pool');
const { requireAuth } = require('../middleware/auth');
const { ADMIN_ROLES, requireRole } = require('../middleware/roles');
const { logAction } = require('../lib/audit');
const { localDateString } = require('../lib/currency');
const { baseFleet } = require('../lib/fleetOrder');
const { inTransaction, fillPlannedDate, clearPlannedDate, isRealDay } = require('../lib/plannedDates');
const planner = require('../lib/groundPlanner');
const { listCrewWithCurrency } = require('./crew');

const router = express.Router();

router.use(requireAuth);
router.use(requireRole(...ADMIN_ROLES));

const { COURSES, COURSE_KEYS } = planner;
const day = (column) => `to_char(${column}, 'YYYY-MM-DD')`;
const dateString = z.string().refine(isRealDay, 'Not a real date');

// Every current crew member with what the planner needs to know about them.
async function loadPeople() {
  const [members, planned, settings] = await Promise.all([
    listCrewWithCurrency(),
    pool.query(
      `SELECT crew_member_id, check_key, ${day('planned_date')} AS date FROM crew_planned_checks
       WHERE check_key = ANY($1) AND planned_date IS NOT NULL`,
      [COURSE_KEYS],
    ),
    pool.query(`SELECT crew_member_id, ground_excluded, ep_fleet, ${day('last_day')} AS last_day FROM sim_pilot_settings`),
  ]);
  const settingsById = new Map(settings.rows.map((s) => [s.crew_member_id, s]));
  const plannedById = new Map();
  for (const p of planned.rows) {
    if (!plannedById.has(p.crew_member_id)) plannedById.set(p.crew_member_id, {});
    plannedById.get(p.crew_member_id)[p.check_key] = p.date;
  }

  return members.map((m) => {
    const own = settingsById.get(m.id) || {};
    const due = {};
    const training = {};
    for (const course of COURSE_KEYS) {
      const item = m.currency?.[course];
      if (!item) continue;
      due[course] = item.dueDate ? localDateString(new Date(item.dueDate)) : null;
      training[course] = !!item.trainingGate;
    }
    return {
      id: m.id,
      name: m.name,
      type: m.type,
      rank: m.role,
      fleets: [...new Set((m.fleets || []).map(baseFleet))],
      epFleet: own.ep_fleet || null,
      excluded: !!own.ground_excluded,
      lastDay: own.last_day || null,
      due,
      training,
      planned: plannedById.get(m.id) || {},
    };
  });
}

async function loadAccepted() {
  const { rows } = await pool.query(
    `SELECT id, course, audience AS "group", ${day('day')} AS day, people, accepted_by_name AS "acceptedByName" FROM ground_sessions`,
  );
  return rows;
}

router.get('/', async (req, res) => {
  const today = localDateString();
  const [people, accepted] = await Promise.all([loadPeople(), loadAccepted()]);
  const plan = planner.planGroundSessions({ today, people, accepted });
  const acceptedBy = new Map(accepted.map((a) => [a.id, a.acceptedByName]));

  // People who can't be planned at all, after those overdue or without a day.
  const unplanned = [];
  for (const p of people) {
    if (p.excluded || (p.lastDay && p.lastDay < today)) continue;
    for (const course of Object.keys(p.due)) {
      const row = { crewMemberId: p.id, name: p.name, course, due: null };
      if (!planner.groupFor(p, course)) unplanned.push({ ...row, reason: 'NO_FLEET' });
      // Someone still in training gets their first one as part of it.
      else if (!p.due[course] && !p.training[course] && !p.planned[course]) unplanned.push({ ...row, reason: 'NO_DATE' });
    }
  }

  res.json({
    today,
    courses: COURSES,
    groups: planner.GROUP_LABELS,
    sessions: plan.sessions.map((s) => ({ ...s, acceptedByName: (s.id && acceptedBy.get(s.id)) || null })),
    attention: [...plan.attention, ...unplanned],
    people: people.map((p) => ({
      crewMemberId: p.id,
      name: p.name,
      type: p.type,
      rank: p.rank,
      fleets: p.fleets,
      bothTypes: planner.isBothTypes(p),
      epFleet: p.epFleet,
      excluded: p.excluded,
      lastDay: p.lastDay,
    })),
  });
});

const settingsSchema = z.object({
  excluded: z.boolean().optional(),
  lastDay: dateString.nullable().optional(),
  epFleet: z.enum(['DASH_8', 'FOKKER_100']).optional(),
}).strict();
const SETTING_COLUMNS = { excluded: 'ground_excluded', lastDay: 'last_day', epFleet: 'ep_fleet' };

router.patch('/people/:crewMemberId', async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Check the date entered' });
  const keys = Object.keys(parsed.data);
  if (!keys.length) return res.status(400).json({ error: 'Nothing to change' });
  const person = (await loadPeople()).find((p) => p.id === req.params.crewMemberId);
  if (!person) return res.status(404).json({ error: 'Not found' });

  const columns = keys.map((k) => SETTING_COLUMNS[k]);
  await pool.query(
    `INSERT INTO sim_pilot_settings (crew_member_id, updated_by, ${columns.join(', ')})
     VALUES ($1, $2, ${columns.map((_, i) => `$${i + 3}`).join(', ')})
     ON CONFLICT (crew_member_id) DO UPDATE SET updated_by = $2, updated_at = now(),
       ${columns.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`,
    [person.id, req.user.id, ...keys.map((k) => parsed.data[k])],
  );
  await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'sim_pilot_settings', targetId: person.id });
  res.json({ crewMemberId: person.id });
});

// Why these people can't be booked on this session, or null if they can.
async function bookingError({ course, group, date, ids, people, ignoreSession }) {
  const byId = new Map(people.map((p) => [p.id, p]));
  for (const id of ids) {
    const person = byId.get(id);
    if (!person || !(course in person.due) || planner.groupFor(person, course) !== group) {
      return [400, `${person?.name || 'Someone chosen'} does not belong in this session`];
    }
  }
  const today = localDateString();
  const elsewhere = (await loadAccepted()).filter((a) => a.course === course && a.day >= today && a.id !== ignoreSession);
  for (const id of ids) {
    const person = byId.get(id);
    // A different date on the profile since means they have left that session.
    const other = elsewhere.find((a) => a.day !== date && a.people.some((p) => p.crewMemberId === id)
      && (!person.planned[course] || person.planned[course] === a.day));
    if (other) return [409, `${person.name} is already in an accepted ${COURSES[course].label} session - remove it first`];
  }
  return null;
}

const sessionSchema = z.object({
  course: z.enum(COURSE_KEYS),
  group: z.string(),
  day: dateString,
  people: z.array(z.string().uuid()).min(1),
});

// Accept a session, with the date and people as shown or as changed.
router.post('/sessions', async (req, res) => {
  const parsed = sessionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Choose a date and at least one person' });
  const { course, group, day: date, people: ids } = parsed.data;
  if (date < localDateString()) return res.status(400).json({ error: 'That date is in the past' });
  if (new Set(ids).size !== ids.length) return res.status(400).json({ error: 'Someone is listed twice' });
  const { max, label } = COURSES[course];
  if (max && ids.length > max) return res.status(400).json({ error: `${label} takes no more than ${max} people` });
  const problem = await bookingError({ course, group, date, ids, people: await loadPeople() });
  if (problem) return res.status(problem[0]).json({ error: problem[1] });

  const { rows: userRows } = await pool.query('SELECT name FROM users WHERE id = $1', [req.user.id]);
  const sessionId = await inTransaction(async (client) => {
    const saved = [];
    for (const id of ids) saved.push({ crewMemberId: id, filled: await fillPlannedDate(client, id, course, date) });
    const { rows } = await client.query(
      `INSERT INTO ground_sessions (course, audience, day, people, accepted_by, accepted_by_name)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [course, group, date, JSON.stringify(saved), req.user.id, userRows[0]?.name || null],
    );
    return rows[0].id;
  });
  await logAction({ userId: req.user.id, action: 'CREATE', targetTable: 'ground_sessions', targetId: sessionId });
  res.status(201).json({ id: sessionId });
});

// Add one more person to a session already accepted.
router.post('/sessions/:id/people', async (req, res) => {
  const parsed = z.object({ crewMemberId: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Choose a person' });
  const { crewMemberId } = parsed.data;
  const session = (await loadAccepted()).find((a) => a.id === req.params.id);
  if (!session) return res.status(404).json({ error: 'Not found' });
  if (session.day < localDateString()) return res.status(400).json({ error: 'That session has passed' });

  const people = await loadPeople();
  const byId = new Map(people.map((p) => [p.id, p]));
  const attending = session.people.filter((m) => {
    const planned = byId.get(m.crewMemberId)?.planned[session.course];
    return byId.has(m.crewMemberId) && (!planned || planned === session.day);
  });
  if (attending.some((m) => m.crewMemberId === crewMemberId)) return res.status(409).json({ error: 'Already in this session' });
  const { max, label } = COURSES[session.course];
  if (max && attending.length >= max) return res.status(409).json({ error: `${label} takes no more than ${max} people` });
  const problem = await bookingError({
    course: session.course, group: session.group, date: session.day, ids: [crewMemberId], people, ignoreSession: session.id,
  });
  if (problem) return res.status(problem[0]).json({ error: problem[1] });

  await inTransaction(async (client) => {
    const filled = await fillPlannedDate(client, crewMemberId, session.course, session.day);
    const kept = session.people.filter((m) => m.crewMemberId !== crewMemberId);
    await client.query('UPDATE ground_sessions SET people = $2 WHERE id = $1', [session.id, JSON.stringify([...kept, { crewMemberId, filled }])]);
  });
  await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'ground_sessions', targetId: session.id });
  res.status(201).json({ id: session.id });
});

router.delete('/sessions/:id', async (req, res) => {
  const removed = await inTransaction(async (client) => {
    const { rows } = await client.query(
      `DELETE FROM ground_sessions WHERE id = $1 RETURNING id, course, ${day('day')} AS day, people`,
      [req.params.id],
    );
    for (const p of rows[0]?.people || []) {
      if (p.filled) await clearPlannedDate(client, p.crewMemberId, rows[0].course, rows[0].day);
    }
    return rows[0];
  });
  if (!removed) return res.status(404).json({ error: 'Not found' });
  await logAction({ userId: req.user.id, action: 'DELETE', targetTable: 'ground_sessions', targetId: removed.id });
  res.status(204).send();
});

module.exports = router;
