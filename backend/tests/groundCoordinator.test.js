// Training Coordinator, ground courses: the operator's rules for suggested
// session dates, and which planned dates accepting or removing one touches.
// Everyone here is made up.
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import planner from '../src/lib/groundPlanner.js';
import sim from '../src/lib/simPlanner.js';
import { createUser, loginAgent } from './helpers.js';
import pool from '../db/pool.js';

const { planGroundSessions, COURSES } = planner;
const { addDays, addMonths } = sim;
const TODAY = '2026-12-04';
const MON = 1;
const FRI = 5;
const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const EP = 'emergencyProcedures';
const SMOKE = 'smokeFireTraining';
const SLIDE = 'f100SlideTraining';

function person(id, { type = 'PILOT', fleets = ['FOKKER_100'], due = { [EP]: '2027-03-31' }, ...rest } = {}) {
  return { id, name: id, type, fleets, due, planned: {}, excluded: false, lastDay: null, epFleet: null, ...rest };
}
const plan = (people, accepted) => planGroundSessions({ today: TODAY, people, accepted });
const first = (result, course = EP) => result.sessions.find((s) => s.course === course);
const ids = (session) => session.people.map((p) => p.crewMemberId).sort();

describe('ground session rules', () => {
  it('groups people within the early window, on the latest day that suits', () => {
    const result = plan([
      person('a'),
      person('b', { due: { [EP]: '2027-04-10' } }),
      person('c', { due: { [EP]: '2027-04-20' } }),
      person('d', { due: { [EP]: '2027-06-30' } }),
    ]);
    const session = first(result);
    expect(ids(session)).toEqual(['a', 'b', 'c']);
    expect(session.day).toBe('2027-03-29');
    expect(session.flags).toEqual([]);
    const alone = result.sessions.find((s) => s.people.some((p) => p.crewMemberId === 'd'));
    expect(alone.flags).toEqual(['BELOW_MIN']);
  });

  it('keeps pilots by type, cabin attendants apart, and puts one on both types where chosen', () => {
    const both = { type: 'CABIN_ATTENDANT', fleets: ['DASH_8', 'FOKKER_100'] };
    const result = plan([
      person('f100'),
      person('dash', { fleets: ['DASH_8'] }),
      person('cabinBoth', both),
      person('cabinChose', { ...both, epFleet: 'DASH_8' }),
    ]);
    expect(Object.fromEntries(result.sessions.map((s) => [s.group, ids(s)]))).toEqual({
      PILOT_FOKKER_100: ['f100'],
      PILOT_DASH_8: ['dash'],
      CA_FOKKER_100: ['cabinBoth'],
      CA_DASH_8: ['cabinChose'],
    });
  });

  it('uses each fleet\'s days, one session a day', () => {
    const result = plan([
      person('f100'),
      person('dash', { fleets: ['DASH_8'] }),
      person('metro', { fleets: ['METRO_23'] }),
    ]);
    const days = Object.fromEntries(result.sessions.map((s) => [s.group, s.day]));
    expect([MON, FRI]).toContain(weekday(days.PILOT_FOKKER_100));
    expect(weekday(days.PILOT_DASH_8)).toBe(FRI);
    expect(weekday(days.PILOT_METRO_23)).toBe(FRI);
    expect(new Set(Object.values(days)).size).toBe(3);
  });

  it('holds no more than 8 for EP', () => {
    const result = plan(Array.from({ length: 10 }, (_, i) => person(`p${i}`)));
    expect(result.sessions.map((s) => s.people.length).sort()).toEqual([2, 8]);
  });

  it('mixes everyone for Smoke & Fire, on a Friday with a Metro pilot', () => {
    const result = plan([
      person('pilot', { due: { [SMOKE]: '2027-05-10' } }),
      person('cabin', { type: 'CABIN_ATTENDANT', fleets: ['DASH_8'], due: { [SMOKE]: '2027-07-01' } }),
      person('metro', { fleets: ['METRO_23'], due: { [SMOKE]: '2027-08-01' } }),
      person('slideOnly', { due: { [SLIDE]: '2027-05-10' } }),
    ]);
    const smoke = first(result, SMOKE);
    expect(ids(smoke)).toEqual(['cabin', 'metro', 'pilot']);
    expect(weekday(smoke.day)).toBe(FRI);
    expect(smoke.day <= '2027-05-10').toBe(true);
    expect(first(result, SLIDE).group).toBe('F100');
  });

  it('keeps every limit across a made-up roster for 12 months', () => {
    let seed = 11;
    const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    const fleets = ['FOKKER_100', 'DASH_8', 'METRO_23'];
    const people = Array.from({ length: 90 }, (_, i) => person(`p${i}`, {
      type: i % 4 === 3 ? 'CABIN_ATTENDANT' : 'PILOT',
      fleets: i % 4 === 3 ? ['DASH_8'] : [fleets[i % 3]],
      due: { [EP]: addDays('2026-12-20', random(360)), [SMOKE]: addDays('2026-12-20', random(1000)) },
    }));
    const result = plan(people);
    for (const s of result.sessions) {
      const rules = COURSES[s.course];
      expect([MON, FRI]).toContain(weekday(s.day));
      if (rules.max) expect(s.people.length).toBeLessThanOrEqual(rules.max);
      for (const p of s.people) {
        expect(s.day <= p.due, `${p.crewMemberId} after ${p.due}`).toBe(true);
        expect(s.day >= addMonths(p.due, -rules.earlyMonths), `${p.crewMemberId} too early`).toBe(true);
      }
    }
    // Everyone due in the year is in a session or flagged.
    const flagged = new Set(result.attention.map((a) => a.crewMemberId));
    for (const p of people.filter((x) => x.due[EP] <= addMonths(TODAY, 12) && !flagged.has(x.id))) {
      expect(result.sessions.some((s) => s.course === EP && s.people.some((m) => m.crewMemberId === p.id))).toBe(true);
    }
  });

  it('flags overdue people, ignores those left out, and stops at a last day', () => {
    const result = plan([
      person('late', { due: { [EP]: '2026-11-01' } }),
      person('out', { excluded: true }),
      person('leaver', { lastDay: '2026-12-23' }),
    ]);
    expect(result.sessions).toEqual([]);
    expect(result.attention).toEqual([expect.objectContaining({ crewMemberId: 'late', reason: 'OVERDUE' })]);
  });

  it('offers a booked session to others who fit, without adding them', () => {
    const result = plan([
      person('booked', { planned: { [EP]: '2027-03-26' } }),
      person('other', { due: { [EP]: '2027-04-09' } }),
    ]);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]).toMatchObject({ source: 'planned', day: '2027-03-26' });
    expect(ids(result.sessions[0])).toEqual(['booked']);
    expect(result.sessions[0].canAdd.map((p) => p.crewMemberId)).toEqual(['other']);
  });
});

async function signedIn(role, email) {
  const user = await createUser({ email, role, name: `${role} user` });
  const agent = request.agent(app);
  await loginAgent(agent, email);
  return { user, agent };
}

// A Dash 8 pilot whose last EP leaves it due in about two months.
async function crewPilot(lastName) {
  const today = new Date().toISOString().slice(0, 10);
  const { rows } = await pool.query(
    `INSERT INTO crew_members (first_name, last_name, type, role, fleets, seed_ep_date)
     VALUES ('Test', $1, 'PILOT', 'CAPTAIN', '{DASH_8}', $2) RETURNING id`,
    [lastName, addDays(today, -305)],
  );
  return rows[0].id;
}

async function plannedDates() {
  const { rows } = await pool.query(
    `SELECT crew_member_id AS id, to_char(planned_date, 'YYYY-MM-DD') AS date FROM crew_planned_checks
     WHERE check_key = 'emergencyProcedures' ORDER BY crew_member_id`,
  );
  return rows;
}

describe('ground coordinator access and saving', () => {
  it('is open to the Planning tab roles only', async () => {
    const { agent } = await signedIn('ALTERNATE', 'alt@test.local');
    expect((await agent.get('/api/coordinator/ground')).status).toBe(200);
    const { agent: examiner } = await signedIn('EXAMINER', 'ex@test.local');
    expect((await examiner.get('/api/coordinator/ground')).status).toBe(403);
    expect((await examiner.post('/api/coordinator/ground/sessions').send({})).status).toBe(403);
  });

  it('fills planned dates on accepting, takes more people, and clears them on removing', async () => {
    const { agent } = await signedIn('HOFO', 'hofo@test.local');
    const a = await crewPilot('Alpha');
    const b = await crewPilot('Bravo');
    const before = (await agent.get('/api/coordinator/ground')).body;
    const suggestion = before.sessions.find((s) => s.course === EP);
    expect(ids(suggestion)).toEqual([a, b].sort());

    const saved = await agent.post('/api/coordinator/ground/sessions')
      .send({ course: EP, group: suggestion.group, day: suggestion.day, people: [a] });
    expect(saved.status).toBe(201);
    expect(await plannedDates()).toEqual([{ id: a, date: suggestion.day }]);

    const offered = (await agent.get('/api/coordinator/ground')).body.sessions.find((s) => s.id === saved.body.id);
    expect(offered.canAdd.map((p) => p.crewMemberId)).toEqual([b]);
    expect((await agent.post(`/api/coordinator/ground/sessions/${saved.body.id}/people`).send({ crewMemberId: b })).status).toBe(201);
    expect((await plannedDates()).map((p) => p.date)).toEqual([suggestion.day, suggestion.day]);

    // Not twice, and not into another group's session.
    expect((await agent.post(`/api/coordinator/ground/sessions/${saved.body.id}/people`).send({ crewMemberId: b })).status).toBe(409);
    expect((await agent.post('/api/coordinator/ground/sessions')
      .send({ course: EP, group: 'PILOT_METRO_23', day: suggestion.day, people: [a] })).status).toBe(400);

    expect((await agent.delete(`/api/coordinator/ground/sessions/${saved.body.id}`)).status).toBe(204);
    expect(await plannedDates()).toEqual([]);
  });

  it('keeps a leave-out for ground courses apart from the sim', async () => {
    const { agent } = await signedIn('HOTC', 'hotc@test.local');
    const id = await crewPilot('Charlie');
    expect((await agent.patch(`/api/coordinator/ground/people/${id}`).send({ excluded: true })).status).toBe(200);
    expect((await agent.get('/api/coordinator/ground')).body.sessions).toEqual([]);
    expect((await agent.get('/api/coordinator')).body.pilots.find((p) => p.crewMemberId === id).excluded).toBe(false);
  });
});
