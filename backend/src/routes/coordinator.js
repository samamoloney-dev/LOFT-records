// Training Coordinator: suggested simulator dates for pilots' IPC and PC visits.
// The rules are in lib/simPlanner.js. Suggestions change nothing. Saving a visit
// (an accepted suggestion, or one added by hand) keeps both days here and puts
// the check day in each pilot's planned date box; removing it takes back only
// the dates it put there.
const express = require('express');
const { z } = require('zod');
const pool = require('../../db/pool');
const { requireAuth } = require('../middleware/auth');
const { ADMIN_ROLES, requireRole } = require('../middleware/roles');
const { logAction } = require('../lib/audit');
const { localDateString } = require('../lib/currency');
const planner = require('../lib/simPlanner');
const { listCrewWithCurrency } = require('./crew');

const router = express.Router();

router.use(requireAuth);
router.use(requireRole(...ADMIN_ROLES));

// IPCs flown from this date are worked out by the tab and wait to be confirmed.
const CONFIRM_IPC_FROM = '2026-12-03';
const EITHER_SEAT_ROLES = ['TRAINING_CAPTAIN', 'CC', 'EXAMINER'];
const FLEET_LABELS = { DASH_8: 'Dash 8', FOKKER_100: 'Fokker 100', METRO_23: 'Metro 23' };
// The planned date box on the crew profile for each kind of visit.
const CHECK_KEY = { IPC: 'ipc', PC: 'proficiencyCheck' };
const day = (column) => `to_char(${column}, 'YYYY-MM-DD')`;

// A real calendar day, e.g. not 31 February or a five-digit year.
const dateString = z.string().regex(/^20\d\d-\d\d-\d\d$/).refine((s) => {
  const ms = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}, 'Not a real date');

// Every current pilot with what the planner needs to know about them.
async function loadPilots(today) {
  const [members, checks, seeds, planned, settings] = await Promise.all([
    listCrewWithCurrency({ type: 'PILOT' }),
    // Superseded forms are archived but are still part of the history. One
    // archived for being wrong is not newer than the current form, so only
    // archived forms older than the current one count.
    pool.query(
      `WITH done AS (
         SELECT crew_member_id, details->>'variant' AS variant, archived,
                (completed_at AT TIME ZONE 'Australia/Perth')::date AS flown
         FROM checks
         WHERE check_type = 'RECURRENT_SIMULATOR' AND completed_at IS NOT NULL
           AND result IS DISTINCT FROM 'FAIL' AND crew_member_id IS NOT NULL
           AND details->>'variant' IN ('IPC_PC', 'PC')
       )
       SELECT d.crew_member_id, d.variant, ${day('d.flown')} AS date FROM done d
       WHERE d.archived = false OR d.flown < (
         SELECT max(c.flown) FROM done c
         WHERE c.crew_member_id = d.crew_member_id AND c.variant = d.variant AND c.archived = false)`,
    ),
    pool.query(`SELECT id, ${day('seed_ipc_date')} AS ipc, ${day('seed_pc_date')} AS pc FROM crew_members WHERE type = 'PILOT' AND archived = false`),
    pool.query(
      `SELECT crew_member_id, check_key, ${day('planned_date')} AS date FROM crew_planned_checks
       WHERE check_key IN ('ipc', 'proficiencyCheck') AND planned_date IS NOT NULL`,
    ),
    pool.query(
      `SELECT crew_member_id, ${day('ipc_valid_to')} AS ipc_valid_to, ${day('ipc_basis_date')} AS ipc_basis_date,
              either_seat, ${day('ready_from')} AS ready_from, excluded, ${day('last_day')} AS last_day
       FROM sim_pilot_settings`,
    ),
  ]);

  const records = new Map();
  const add = (id, record) => {
    if (!record.date || record.date > today) return;
    if (!records.has(id)) records.set(id, []);
    records.get(id).push(record);
  };
  for (const c of checks.rows) add(c.crew_member_id, { date: c.date, ipc: c.variant === 'IPC_PC' });
  for (const s of seeds.rows) {
    add(s.id, { date: s.ipc, ipc: true });
    add(s.id, { date: s.pc, ipc: false });
  }
  const settingsById = new Map(settings.rows.map((s) => [s.crew_member_id, s]));

  return members.map((m) => {
    const own = settingsById.get(m.id) || {};
    const events = planner.mergeEvents(records.get(m.id) || []);
    const ipc = planner.resolveIpcValidTo({
      events, stored: own.ipc_valid_to || null, basis: own.ipc_basis_date || null, confirmFrom: CONFIRM_IPC_FROM,
    });
    const eitherSeatDefault = EITHER_SEAT_ROLES.includes(m.linkedRole);
    return {
      id: m.id,
      name: m.name,
      fleet: m.fleets.find((f) => planner.SIM_FLEETS.includes(f)) || null,
      rank: m.role,
      eitherSeat: m.role === 'CAPTAIN' && (own.either_seat ?? eitherSeatDefault),
      // Still in ground school or LOFT, as the rest of the system sees it.
      training: !!m.currency?.ipc?.trainingGate,
      readyFrom: own.ready_from || null,
      excluded: !!own.excluded,
      lastDay: own.last_day || null,
      events,
      validTo: ipc.validTo,
      lastIpc: ipc.lastIpc,
      ipcNeedsConfirm: ipc.needsConfirm,
      ipcEntered: ipc.entered,
      planned: planned.rows
        .filter((p) => p.crew_member_id === m.id)
        .map((p) => ({ date: p.date, kind: p.check_key === 'ipc' ? 'IPC' : 'PC' })),
    };
  });
}

async function loadAccepted() {
  const { rows } = await pool.query(
    `SELECT id, fleet, ${day('day1')} AS day1, ${day('day2')} AS day2, pilots, accepted_by_name AS "acceptedByName" FROM sim_visits`,
  );
  return rows;
}

router.get('/', async (req, res) => {
  const today = localDateString();
  const [pilots, accepted] = await Promise.all([loadPilots(today), loadAccepted()]);
  const plan = planner.planSimVisits({ today, pilots, accepted });
  const acceptedBy = new Map(accepted.map((a) => [a.id, a.acceptedByName]));
  const plannedBy = new Map(pilots.map((p) => [p.id, p.planned]));
  const onProfile = (id, date) => (plannedBy.get(id) || []).some((d) => d.date === date);

  // Pilots who can't be planned at all, ahead of those overdue or without a day.
  const unplanned = pilots
    .filter((p) => !p.excluded && !(p.lastDay && p.lastDay < today) && (!p.fleet || (!p.training && p.events.length === 0)))
    .map((p) => ({ crewMemberId: p.id, name: p.name, fleet: p.fleet, reason: p.fleet ? 'NO_DATES' : 'NO_FLEET', kind: null, latest: null }));

  res.json({
    today,
    visits: plan.visits.map((v) => ({
      ...v,
      pilots: v.pilots.map((p) => ({ ...p, onProfile: onProfile(p.crewMemberId, v.day2) })),
      acceptedByName: (v.id && acceptedBy.get(v.id)) || null,
    })),
    attention: [...plan.attention, ...unplanned],
    pilots: pilots.map((p) => {
      const need = planner.nextNeed(p, today);
      const last = p.events[p.events.length - 1];
      return {
        crewMemberId: p.id,
        name: p.name,
        fleet: p.fleet,
        rank: p.rank,
        eitherSeat: p.eitherSeat,
        training: p.training,
        readyFrom: p.readyFrom,
        excluded: p.excluded,
        lastDay: p.lastDay,
        lastCheck: last?.date || null,
        lastIpc: p.lastIpc,
        ipcValidTo: p.validTo,
        ipcNeedsConfirm: p.ipcNeedsConfirm,
        ipcEntered: p.ipcEntered,
        nextKind: need?.kind || null,
        latest: p.training ? planner.latestProficiencyDate(p.events) : need?.latest || null,
        // Before this day an IPC would lose the expiry month.
        ipcWindowOpens: p.validTo ? planner.addMonths(p.validTo, -3) : null,
        planned: p.planned,
      };
    }),
  });
});

const settingsSchema = z.object({
  ipcValidTo: dateString.nullable().optional(),
  eitherSeat: z.boolean().optional(),
  readyFrom: dateString.nullable().optional(),
  excluded: z.boolean().optional(),
  lastDay: dateString.nullable().optional(),
}).strict();

router.patch('/pilots/:crewMemberId', async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Check the date entered' });
  const pilot = (await loadPilots(localDateString())).find((p) => p.id === req.params.crewMemberId);
  if (!pilot) return res.status(404).json({ error: 'Pilot not found' });

  const d = parsed.data;
  const changes = {};
  if (d.ipcValidTo !== undefined) {
    // An IPC is valid to the end of a month, so any day in it means that month.
    changes.ipc_valid_to = d.ipcValidTo ? planner.endOfMonth(d.ipcValidTo) : null;
    changes.ipc_basis_date = d.ipcValidTo ? pilot.lastIpc : null;
  }
  if (d.eitherSeat !== undefined) changes.either_seat = d.eitherSeat;
  if (d.readyFrom !== undefined) changes.ready_from = d.readyFrom;
  if (d.excluded !== undefined) changes.excluded = d.excluded;
  if (d.lastDay !== undefined) changes.last_day = d.lastDay;
  const columns = Object.keys(changes);
  if (columns.length === 0) return res.status(400).json({ error: 'Nothing to change' });

  await pool.query(
    `INSERT INTO sim_pilot_settings (crew_member_id, updated_by, ${columns.join(', ')})
     VALUES ($1, $2, ${columns.map((_, i) => `$${i + 3}`).join(', ')})
     ON CONFLICT (crew_member_id) DO UPDATE SET updated_by = $2, updated_at = now(),
       ${columns.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`,
    [pilot.id, req.user.id, ...columns.map((c) => changes[c])],
  );
  await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'sim_pilot_settings', targetId: pilot.id });
  res.json({ crewMemberId: pilot.id });
});

const visitSchema = z.object({
  fleet: z.enum(['DASH_8', 'FOKKER_100', 'METRO_23']),
  day1: dateString,
  day2: dateString,
  pilots: z.array(z.object({ crewMemberId: z.string().uuid(), kind: z.enum(['IPC', 'PC']) })).min(1).max(2),
});

// Save a visit: a suggestion as shown or with the days changed, or one the user
// has chosen themselves.
router.post('/visits', async (req, res) => {
  const parsed = visitSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Check the dates entered' });
  const { fleet, day1, day2, pilots } = parsed.data;
  const today = localDateString();
  if (day1 < today) return res.status(400).json({ error: 'Day 1 is in the past' });
  if (day2 <= day1) return res.status(400).json({ error: 'Day 2 must be after day 1' });
  if (day2 > planner.addDays(day1, 14)) return res.status(400).json({ error: 'The two days are more than two weeks apart' });

  const ids = pilots.map((p) => p.crewMemberId);
  if (new Set(ids).size !== ids.length) return res.status(400).json({ error: 'The same pilot is listed twice' });
  const everyone = await loadPilots(today);
  const byId = new Map(everyone.map((p) => [p.id, p]));
  if (ids.some((id) => byId.get(id)?.fleet !== fleet)) {
    return res.status(400).json({ error: `Both pilots must be current ${FLEET_LABELS[fleet]} pilots` });
  }

  // One pair of a type in the sim on any day, counting accepted visits and the
  // dates already entered on other pilots' profiles.
  // A pilot since given a different date on their profile has left the visit.
  const upcoming = (await loadAccepted())
    .filter((a) => a.day2 >= today)
    .map((a) => ({ ...a, pilots: a.pilots.filter((p) => !planner.replacedOnProfile(byId.get(p.crewMemberId)?.planned, a.day2, today)) }))
    .filter((a) => a.pilots.length);
  const days = [day1, day2];
  if (upcoming.some((a) => a.fleet === fleet && (days.includes(a.day1) || days.includes(a.day2)))) {
    return res.status(409).json({ error: `Another ${FLEET_LABELS[fleet]} visit is already accepted on one of those days` });
  }
  const booked = everyone.find((p) => p.fleet === fleet && !ids.includes(p.id) && p.planned.some((d) => days.includes(d.date)));
  if (booked) return res.status(409).json({ error: `${booked.name} already has a planned date on one of those days` });
  for (const id of ids) {
    const other = upcoming.find((a) => a.pilots.some((p) => p.crewMemberId === id)
      && a.day2 <= planner.addDays(day2, 60) && a.day2 >= planner.addDays(day2, -60));
    if (other) return res.status(409).json({ error: `${byId.get(id).name} already has an accepted visit within two months - remove it first` });
  }

  const { rows: userRows } = await pool.query('SELECT name FROM users WHERE id = $1', [req.user.id]);
  const client = await pool.connect();
  let visitId;
  try {
    await client.query('BEGIN');
    const saved = [];
    for (const p of pilots) {
      // "filled" records that this save put the date there, so that removing the
      // visit leaves alone a date that was already on the profile. A new date
      // needs rostering again; the assigned examiner and any reason stay.
      const { rowCount } = await client.query(
        `INSERT INTO crew_planned_checks (crew_member_id, check_key, planned_date, rostered)
         VALUES ($1, $2, $3, false)
         ON CONFLICT (crew_member_id, check_key) DO UPDATE SET planned_date = $3, rostered = false
         WHERE crew_planned_checks.planned_date IS DISTINCT FROM $3::date`,
        [p.crewMemberId, CHECK_KEY[p.kind], day2],
      );
      saved.push({ ...p, filled: rowCount > 0 });
    }
    const { rows } = await client.query(
      `INSERT INTO sim_visits (fleet, day1, day2, pilots, accepted_by, accepted_by_name)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [fleet, day1, day2, JSON.stringify(saved), req.user.id, userRows[0]?.name || null],
    );
    visitId = rows[0].id;
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  await logAction({ userId: req.user.id, action: 'CREATE', targetTable: 'sim_visits', targetId: visitId });
  for (const id of ids) {
    await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'crew_planned_checks', targetId: id });
  }
  res.status(201).json({ id: visitId });
});

router.delete('/visits/:id', async (req, res) => {
  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN');
    ({ rows } = await client.query(`DELETE FROM sim_visits WHERE id = $1 RETURNING id, ${day('day2')} AS day2, pilots`, [req.params.id]));
    for (const p of rows[0]?.pilots || []) {
      if (!p.filled) continue;
      // Only if the box still holds this visit's date. A row kept for its reason
      // just loses the date, as when the box is cleared on the profile.
      const box = [p.crewMemberId, CHECK_KEY[p.kind], rows[0].day2];
      await client.query(
        'DELETE FROM crew_planned_checks WHERE crew_member_id = $1 AND check_key = $2 AND planned_date = $3 AND reason IS NULL',
        box,
      );
      await client.query(
        'UPDATE crew_planned_checks SET planned_date = NULL, rostered = false WHERE crew_member_id = $1 AND check_key = $2 AND planned_date = $3',
        box,
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({ userId: req.user.id, action: 'DELETE', targetTable: 'sim_visits', targetId: rows[0].id });
  res.status(204).send();
});

module.exports = router;
