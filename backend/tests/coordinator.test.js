// Training Coordinator: the operator's rules for suggested simulator dates, and
// which planned dates saving or removing a visit touches. All pilots are made up.
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import planner from '../src/lib/simPlanner.js';
import { createUser, loginAgent } from './helpers.js';
import pool from '../db/pool.js';

const { addDays, addMonths, nextIpcValidTo, resolveIpcValidTo, mergeEvents, nextNeed, planSimVisits } = planner;
const TODAY = '2026-12-03';
const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const MON = 1;
const TUE = 2;
const FRI = 5;

// A pilot on the usual cycle: IPC, then a PC about six months later.
function pilot(id, { fleet = 'DASH_8', rank = 'CAPTAIN', ipc = '2026-03-10', pc = '2026-09-10', validTo, ...rest } = {}) {
  const events = mergeEvents([ipc && { date: ipc, ipc: true }, pc && { date: pc, ipc: false }]);
  return {
    id, name: id, fleet, rank, eitherSeat: false, training: false, readyFrom: null, planned: [], events,
    validTo: validTo !== undefined ? validTo : resolveIpcValidTo({ events }).validTo,
    ...rest,
  };
}
const suggested = (plan) => plan.visits.filter((v) => v.source === 'suggested');
const visitsOf = (plan, id) => plan.visits.filter((v) => v.pilots.some((p) => p.crewMemberId === id));
const idsIn = (visit) => visit.pilots.map((p) => p.crewMemberId).sort();

describe('due date rules', () => {
  it('takes whichever rule runs out first: 365 days before the IPC month end', () => {
    const need = nextNeed(pilot('a'), TODAY);
    expect(need).toMatchObject({ kind: 'IPC', latest: '2027-03-10', earliest: '2027-01-10' });
  });

  it('holds a proficiency check to 8 months after the last one', () => {
    const need = nextNeed(pilot('a', { ipc: '2026-03-10', pc: '2026-05-10' }), TODAY);
    expect(need.latest).toBe('2027-01-10');
  });

  it('keeps the IPC month when flown up to 3 months early, and not before that', () => {
    expect(nextIpcValidTo('2027-03-31', '2027-01-15')).toBe('2028-03-31');
    expect(nextIpcValidTo('2027-03-31', '2026-12-01')).toBe('2027-12-31');
    expect(nextIpcValidTo(null, '2026-03-10')).toBe('2027-03-31');
  });

  it('never suggests an IPC so early that the month is lost', () => {
    // Renewed early before: the IPC runs to May but the 365 days end in March.
    const need = nextNeed(pilot('a', { validTo: '2027-05-31' }), TODAY);
    expect(need).toMatchObject({ kind: 'IPC', latest: '2027-03-10', earliest: '2027-02-28' });
  });

  it('works the IPC month forward from an entry, and asks for it to be confirmed', () => {
    const events = mergeEvents([{ date: '2026-03-10', ipc: true }, { date: '2027-01-15', ipc: true }]);
    expect(resolveIpcValidTo({ events, stored: '2027-03-31', basis: '2026-03-10', confirmFrom: TODAY }))
      .toMatchObject({ validTo: '2028-03-31', needsConfirm: true });
    expect(resolveIpcValidTo({ events, stored: '2028-02-29', basis: '2027-01-15', confirmFrom: TODAY }))
      .toMatchObject({ validTo: '2028-02-29', needsConfirm: false });
    // Imported history alone is filled in without asking.
    expect(resolveIpcValidTo({ events: [events[0]], confirmFrom: TODAY }))
      .toMatchObject({ validTo: '2027-03-31', needsConfirm: false });
  });

  it('counts two records a day apart as one sim visit', () => {
    expect(mergeEvents([{ date: '2026-02-15', ipc: true }, { date: '2026-02-16', ipc: false }]))
      .toEqual([{ date: '2026-02-16', ipc: true }]);
  });
});

describe('pairing', () => {
  it('pairs a Captain with a First Officer even when another Captain is due closer', () => {
    const plan = planSimVisits({
      today: TODAY,
      pilots: [
        pilot('capt1'),
        pilot('capt2', { ipc: '2026-03-11', pc: '2026-09-11' }),
        pilot('fo', { rank: 'FIRST_OFFICER', ipc: '2026-04-20', pc: '2026-10-20' }),
      ],
    });
    const first = visitsOf(plan, 'capt1')[0];
    expect(idsIn(first)).toEqual(['capt1', 'fo']);
    expect(first.flags).toEqual([]);
  });

  it('marks two of the same rank, but not when one can sit in either seat', () => {
    const same = planSimVisits({ today: TODAY, pilots: [pilot('capt1'), pilot('capt2')] });
    expect(suggested(same)[0].flags).toEqual(['SAME_RANK']);
    const trainingCaptain = planSimVisits({ today: TODAY, pilots: [pilot('capt1'), pilot('capt2', { eitherSeat: true })] });
    expect(suggested(trainingCaptain)[0].flags).toEqual([]);
  });

  it('does not pair across types, and flags a pilot with nobody within 2 months', () => {
    const plan = planSimVisits({
      today: TODAY,
      pilots: [
        pilot('dash'),
        pilot('metro', { fleet: 'METRO_23', rank: 'FIRST_OFFICER' }),
        pilot('later', { rank: 'FIRST_OFFICER', ipc: '2026-10-20', pc: null }),
      ],
    });
    const first = visitsOf(plan, 'dash')[0];
    expect(first.pilots).toHaveLength(1);
    expect(first.flags).toContain('NO_PARTNER');
  });
});

describe('sim days', () => {
  const roster = (fleet) => Array.from({ length: 6 }, (_, i) => pilot(`${fleet}${i}`, {
    fleet,
    rank: i % 2 ? 'FIRST_OFFICER' : 'CAPTAIN',
    ipc: addDays('2026-03-02', i * 3),
    pc: addDays('2026-09-02', i * 3),
  }));

  it('books Dash 8 on Monday and Tuesday', () => {
    for (const v of suggested(planSimVisits({ today: TODAY, pilots: roster('DASH_8') }))) {
      expect([weekday(v.day1), weekday(v.day2), addDays(v.day1, 1)]).toEqual([MON, TUE, v.day2]);
    }
  });

  it('books Fokker 100 on Mondays and Fridays, a week apart for preference', () => {
    const visits = suggested(planSimVisits({ today: TODAY, pilots: roster('FOKKER_100') }));
    for (const v of visits) {
      expect([MON, FRI]).toContain(weekday(v.day1));
      expect([MON, FRI]).toContain(weekday(v.day2));
    }
    expect([weekday(visits[0].day1), addDays(visits[0].day1, 7)]).toEqual([MON, visits[0].day2]);
  });

  it('books Metro 23 on any two days in a row', () => {
    for (const v of suggested(planSimVisits({ today: TODAY, pilots: roster('METRO_23') }))) {
      expect(addDays(v.day1, 1)).toBe(v.day2);
    }
  });

  it('keeps every rule across a whole made-up roster for 12 months', () => {
    // A fixed pseudo-random sequence, so a failure can be repeated.
    let seed = 7;
    const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    const pilots = [];
    for (const fleet of planner.SIM_FLEETS) {
      for (let i = 0; i < 24; i += 1) {
        const ipc = addDays('2025-12-15', random(170));
        pilots.push(pilot(`${fleet}-${i}`, {
          fleet, rank: i % 2 ? 'FIRST_OFFICER' : 'CAPTAIN', eitherSeat: i % 8 === 0, ipc, pc: addDays(ipc, 170 + random(20)),
        }));
      }
    }
    const plan = planSimVisits({ today: TODAY, pilots });
    const used = new Set();
    for (const v of suggested(plan)) {
      expect(v.day1 > TODAY).toBe(true);
      expect(v.day2 > v.day1).toBe(true);
      for (const d of [v.day1, v.day2]) {
        expect(used.has(`${v.fleet}|${d}`), `${v.fleet} double booked on ${d}`).toBe(false);
        used.add(`${v.fleet}|${d}`);
      }
      for (const p of v.pilots) {
        expect(p.crewMemberId.startsWith(v.fleet)).toBe(true);
        expect(v.day2 <= p.latest, `${p.crewMemberId} suggested after ${p.latest}`).toBe(true);
        expect(v.day2 >= addMonths(p.latest, -2), `${p.crewMemberId} more than 2 months early`).toBe(true);
      }
    }
    // Each pilot's history plus suggestions still meets both proficiency limits.
    const flagged = new Set(plan.attention.map((a) => a.crewMemberId));
    for (const p of pilots.filter((x) => !flagged.has(x.id))) {
      const dates = [...p.events.map((e) => e.date), ...visitsOf(plan, p.id).map((v) => v.day2)].sort();
      expect(dates.length).toBeGreaterThanOrEqual(3);
      for (let i = p.events.length; i < dates.length; i += 1) {
        expect(dates[i] <= addDays(dates[i - 2], 365), `${p.id} 365 days at ${dates[i]}`).toBe(true);
        expect(dates[i] <= addMonths(dates[i - 1], 8), `${p.id} 8 months at ${dates[i]}`).toBe(true);
      }
    }
    expect(flagged.size).toBeLessThan(pilots.length / 10);
  });
});

describe('pilots in training, overdue pilots and booked dates', () => {
  it('waits for an earliest date for a first IPC, then carries on the cycle', () => {
    const waiting = pilot('new', { training: true, ipc: null, pc: null });
    expect(visitsOf(planSimVisits({ today: TODAY, pilots: [waiting] }), 'new')).toEqual([]);

    const plan = planSimVisits({ today: TODAY, pilots: [{ ...waiting, readyFrom: '2027-02-10' }] });
    const [first, next] = visitsOf(plan, 'new');
    expect(first.day1 >= '2027-02-10').toBe(true);
    expect(first.day1 < '2027-02-24').toBe(true);
    expect(first.pilots[0]).toMatchObject({ kind: 'IPC', latest: null });
    // The PC follows 6 months on.
    expect(next.pilots[0].kind).toBe('PC');
    expect(next.day2 >= addMonths(first.day2, 6)).toBe(true);
    expect(next.day2 < addMonths(first.day2, 7)).toBe(true);
  });

  it('plans a pilot in training with a check on record 6 months after the IPC, without a typed date', () => {
    const trainee = pilot('new', { training: true, ipc: '2026-11-30', pc: null });
    expect(nextNeed(trainee, TODAY)).toMatchObject({ kind: 'PC', earliest: '2027-05-30', latest: '2027-07-30' });
    const [first] = visitsOf(planSimVisits({ today: TODAY, pilots: [trainee] }), 'new');
    expect(first.day2 >= '2027-05-30' && first.day2 <= '2027-06-15').toBe(true);
  });

  it('gives a pilot in training the usual IPC dates, ignoring a typed date on the deadline', () => {
    const trainee = pilot('new', { training: true, ipc: '2026-02-28', pc: '2026-07-28', readyFrom: '2027-02-28' });
    const plan = planSimVisits({ today: TODAY, pilots: [trainee] });
    expect(plan.attention).toEqual([]);
    expect(visitsOf(plan, 'new')[0].day2 <= '2027-02-28').toBe(true);
  });

  it('flags an overdue pilot, still showing any date booked for them', () => {
    const late = pilot('late', { ipc: '2025-03-10', pc: '2025-09-10' });
    expect(planSimVisits({ today: TODAY, pilots: [late] }).attention[0]).toMatchObject({ crewMemberId: 'late', reason: 'OVERDUE' });

    const booked = planSimVisits({ today: TODAY, pilots: [{ ...late, planned: [{ date: '2026-12-08', kind: 'IPC' }] }] });
    expect(visitsOf(booked, 'late')[0]).toMatchObject({ source: 'planned', day2: '2026-12-08' });
  });

  it('keeps a date booked on a profile and does not suggest that visit again', () => {
    const plan = planSimVisits({ today: TODAY, pilots: [pilot('a', { planned: [{ date: '2027-02-09', kind: 'IPC' }] })] });
    const [first, second] = visitsOf(plan, 'a');
    expect(first).toMatchObject({ source: 'planned', day1: '2027-02-08', day2: '2027-02-09' });
    expect(second.source).toBe('suggested');
    expect(second.day2 > '2027-06-01').toBe(true);
  });

  it('works around an accepted visit, and drops it once a profile date replaces it', () => {
    const accepted = [{ id: 'v1', fleet: 'DASH_8', day1: '2027-03-01', day2: '2027-03-02', pilots: [{ crewMemberId: 'a', kind: 'IPC' }] }];
    const others = [pilot('a'), pilot('b', { rank: 'FIRST_OFFICER' })];
    const plan = planSimVisits({ today: TODAY, pilots: others, accepted });
    expect(visitsOf(plan, 'a')[0]).toMatchObject({ source: 'accepted', id: 'v1' });
    expect(visitsOf(plan, 'b')[0].day1).not.toBe('2027-03-01');

    const rebooked = planSimVisits({
      today: TODAY, pilots: [pilot('a', { planned: [{ date: '2027-02-16', kind: 'IPC' }] })], accepted,
    });
    expect(rebooked.visits.some((v) => v.source === 'accepted')).toBe(false);
  });
});

describe('someone leaving', () => {
  it('plans only what falls due by their last day, and nothing once it has passed', () => {
    const leaver = pilot('gone', { lastDay: '2027-04-30' });
    const [only, ...more] = visitsOf(planSimVisits({ today: TODAY, pilots: [leaver] }), 'gone');
    expect(only.day2 <= '2027-03-10').toBe(true);
    expect(more).toEqual([]);

    expect(visitsOf(planSimVisits({ today: TODAY, pilots: [{ ...leaver, lastDay: '2026-12-23' }] }), 'gone')).toEqual([]);
    const past = planSimVisits({ today: TODAY, pilots: [pilot('gone', { ipc: '2025-03-10', pc: '2025-09-10', lastDay: '2026-11-30' })] });
    expect(past).toEqual({ visits: [], attention: [] });
  });

  it('marks a booking after their last day', () => {
    const plan = planSimVisits({ today: TODAY, pilots: [pilot('gone', { lastDay: '2026-12-23', planned: [{ date: '2027-01-12', kind: 'IPC' }] })] });
    expect(visitsOf(plan, 'gone')[0].pilots[0].afterLastDay).toBe(true);
  });
});

async function signedIn(role, email) {
  const user = await createUser({ email, role, name: `${role} user` });
  const agent = request.agent(app);
  await loginAgent(agent, email);
  return { user, agent };
}

// A crew pilot whose IPC was about nine months ago and PC about three.
async function crewPilot(lastName, role = 'CAPTAIN', userId = null) {
  const today = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `INSERT INTO crew_members (first_name, last_name, type, role, fleets, seed_ipc_date, seed_pc_date, user_id)
     VALUES ('Test', $1, 'PILOT', $2, '{DASH_8}', $3, $4, $5) RETURNING id`,
    [lastName, role, addDays(today, -280), addDays(today, -100), userId],
  );
  return rows[0].id;
}

async function plannedDates() {
  const { rows } = await pool.query(
    `SELECT crew_member_id AS id, check_key AS key, to_char(planned_date, 'YYYY-MM-DD') AS date, rostered
     FROM crew_planned_checks ORDER BY crew_member_id, check_key`,
  );
  return rows;
}

describe('coordinator access and saving', () => {
  it('is open to HOTC, HOFO, Flight Ops Admin, Alternate and Safety Manager only', async () => {
    for (const role of ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE', 'SAFETY_MANAGER']) {
      const { agent } = await signedIn(role, `${role.toLowerCase()}@test.local`);
      expect((await agent.get('/api/coordinator')).status, role).toBe(200);
    }
    const { agent } = await signedIn('EXAMINER', 'ex@test.local');
    expect((await agent.get('/api/coordinator')).status).toBe(403);
    expect((await agent.post('/api/coordinator/visits').send({})).status).toBe(403);
  });

  it('suggests a pair, fills their planned dates on accepting, and refuses a double booking', async () => {
    const { agent } = await signedIn('HOFO', 'hofo@test.local');
    const captain = await crewPilot('Captain');
    const officer = await crewPilot('Officer', 'FIRST_OFFICER');
    const spare = await crewPilot('Spare', 'FIRST_OFFICER');

    const before = await agent.get('/api/coordinator');
    const visit = before.body.visits.find((v) => v.pilots.length === 2);
    expect(visit.source).toBe('suggested');

    const body = { fleet: visit.fleet, day1: visit.day1, day2: visit.day2, pilots: visit.pilots.map((p) => ({ crewMemberId: p.crewMemberId, kind: p.kind })) };
    const saved = await agent.post('/api/coordinator/visits').send(body);
    expect(saved.status).toBe(201);
    expect(await plannedDates()).toEqual(visit.pilots
      .map((p) => ({ id: p.crewMemberId, key: p.kind === 'IPC' ? 'ipc' : 'proficiencyCheck', date: visit.day2, rostered: false }))
      .sort((a, b) => a.id.localeCompare(b.id)));

    const after = await agent.get('/api/coordinator');
    expect(after.body.visits.find((v) => v.id === saved.body.id)).toMatchObject({ source: 'accepted', acceptedByName: 'HOFO user', day1: visit.day1 });

    const taken = visit.pilots.map((p) => p.crewMemberId);
    const outsider = [captain, officer, spare].find((id) => !taken.includes(id));
    const clash = await agent.post('/api/coordinator/visits').send({ ...body, pilots: [{ crewMemberId: outsider, kind: 'IPC' }] });
    expect(clash.status).toBe(409);

    expect((await agent.delete(`/api/coordinator/visits/${saved.body.id}`)).status).toBe(204);
    const removed = (await agent.get('/api/coordinator')).body.visits;
    expect(removed.some((v) => v.source !== 'suggested')).toBe(false);
    expect(await plannedDates()).toEqual([]);
  });

  it('saves a visit chosen by hand, shown once with both of its days', async () => {
    const { agent } = await signedIn('HOTC', 'hotc@test.local');
    const captain = await crewPilot('Captain');
    const officer = await crewPilot('Officer', 'FIRST_OFFICER');
    const today = new Date().toISOString().slice(0, 10);
    // Days apart, as a Fokker booking or an unusual one can be.
    const day1 = addDays(today, 20);
    const day2 = addDays(today, 23);
    // One pilot already had the date typed in, with a reason on the same box.
    await pool.query(
      `INSERT INTO crew_planned_checks (crew_member_id, check_key, planned_date, reason, rostered)
       VALUES ($1, 'ipc', $2, 'Sick Leave', true)`,
      [captain, day2],
    );
    const saved = await agent.post('/api/coordinator/visits').send({
      fleet: 'DASH_8', day1, day2, pilots: [{ crewMemberId: captain, kind: 'IPC' }, { crewMemberId: officer, kind: 'IPC' }],
    });
    expect(saved.status).toBe(201);

    const visits = (await agent.get('/api/coordinator')).body.visits.filter((v) => v.source !== 'suggested');
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({ source: 'accepted', day1, day2 });
    expect(visits[0].pilots.map((p) => p.onProfile)).toEqual([true, true]);

    // Removing takes back only the date the visit put there.
    expect((await agent.delete(`/api/coordinator/visits/${saved.body.id}`)).status).toBe(204);
    expect(await plannedDates()).toEqual([{ id: captain, key: 'ipc', date: day2, rostered: true }]);
  });

  it('lets a date changed on the profile replace the saved visit, and a new one be added', async () => {
    const { agent } = await signedIn('HOTC', 'hotc@test.local');
    const id = await crewPilot('Moved');
    const today = new Date().toISOString().slice(0, 10);
    const body = (n) => ({ fleet: 'DASH_8', day1: addDays(today, n - 1), day2: addDays(today, n), pilots: [{ crewMemberId: id, kind: 'IPC' }] });
    const first = await agent.post('/api/coordinator/visits').send(body(20));
    expect(first.status).toBe(201);
    await pool.query('UPDATE crew_planned_checks SET planned_date = $2 WHERE crew_member_id = $1', [id, addDays(today, 40)]);
    expect((await agent.get('/api/coordinator')).body.visits.some((v) => v.id === first.body.id)).toBe(false);

    expect((await agent.post('/api/coordinator/visits').send(body(30))).status).toBe(201);
    // Removing the replaced visit leaves the newer date alone.
    expect((await agent.delete(`/api/coordinator/visits/${first.body.id}`)).status).toBe(204);
    expect(await plannedDates()).toEqual([{ id, key: 'ipc', date: addDays(today, 30), rostered: false }]);
  });

  it('leaves someone out of the suggestions until they are put back', async () => {
    const { agent } = await signedIn('HOTC', 'hotc@test.local');
    const external = await crewPilot('External');
    const officer = await crewPilot('Officer', 'FIRST_OFFICER');
    const listed = (body) => body.visits.filter((v) => v.pilots.some((p) => p.crewMemberId === external));

    expect((await agent.patch(`/api/coordinator/pilots/${external}`).send({ excluded: true })).status).toBe(200);
    const out = (await agent.get('/api/coordinator')).body;
    expect(listed(out)).toEqual([]);
    expect(out.attention.some((a) => a.crewMemberId === external)).toBe(false);
    expect(out.pilots.find((p) => p.crewMemberId === external).excluded).toBe(true);
    expect(out.visits.some((v) => v.pilots.some((p) => p.crewMemberId === officer))).toBe(true);

    expect((await agent.patch(`/api/coordinator/pilots/${external}`).send({ excluded: false })).status).toBe(200);
    expect(listed((await agent.get('/api/coordinator')).body).length).toBeGreaterThan(0);

    // A last day is kept and returned, and nothing later than it is suggested.
    const lastDay = addDays(new Date().toISOString().slice(0, 10), 10);
    expect((await agent.patch(`/api/coordinator/pilots/${external}`).send({ lastDay })).status).toBe(200);
    const leaving = (await agent.get('/api/coordinator')).body;
    expect(leaving.pilots.find((p) => p.crewMemberId === external).lastDay).toBe(lastDay);
    expect(listed(leaving).every((v) => v.day2 <= lastDay)).toBe(true);
  });

  it('stores the IPC month as its last day, and picks up either-seat from the staff role', async () => {
    const { agent } = await signedIn('FLIGHT_OPS_ADMIN', 'foa@test.local');
    const trainer = await createUser({ email: 'tc@test.local', role: 'TRAINING_CAPTAIN', name: 'Trainer Pilot' });
    const id = await crewPilot('Trainer', 'CAPTAIN', trainer.id);
    const find = async () => (await agent.get('/api/coordinator')).body.pilots.find((p) => p.crewMemberId === id);
    expect((await find()).eitherSeat).toBe(true);

    expect((await agent.patch(`/api/coordinator/pilots/${id}`).send({ ipcValidTo: '2027-05-04', eitherSeat: false })).status).toBe(200);
    expect(await find()).toMatchObject({ ipcValidTo: '2027-05-31', ipcEntered: true, eitherSeat: false });
    expect((await agent.patch(`/api/coordinator/pilots/${id}`).send({ ipcValidTo: '2027-02-30' })).status).toBe(400);
  });

  it('leaves a failed check out of the history', async () => {
    const { agent } = await signedIn('HOTC', 'hotc@test.local');
    const id = await crewPilot('Retest');
    const before = (await agent.get('/api/coordinator')).body.pilots.find((p) => p.crewMemberId === id);
    await pool.query(
      `INSERT INTO checks (crew_member_id, check_type, applies_to, completed_at, result, details)
       VALUES ($1, 'RECURRENT_SIMULATOR', 'PILOT', now() - interval '2 days', 'FAIL', '{"variant":"IPC_PC"}')`,
      [id],
    );
    const after = (await agent.get('/api/coordinator')).body.pilots.find((p) => p.crewMemberId === id);
    expect(after.lastIpc).toBe(before.lastIpc);
  });
});
