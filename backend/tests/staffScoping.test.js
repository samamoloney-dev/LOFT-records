// What each kind of staff member is shown: only their own open checks (Check
// Captains, Examiners, Check Cabin Attendants), only LOFT trainees on their own
// fleet and kind (pilot or cabin attendant), and the home page's Coming Up list.
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import pool from '../db/pool.js';
import { createUser, createTrainee, loginAgent } from './helpers.js';

const require = createRequire(import.meta.url);
const { addDays, localDateString } = require('../src/lib/currency');
const inDays = (n) => localDateString(addDays(new Date(), n));

async function signIn(email, role, fleets, name = 'Staff') {
  const user = await createUser({ email, role, fleets, name });
  const agent = request.agent(app);
  await loginAgent(agent, email);
  return { agent, user };
}

async function createPilot(last = 'Person', fleets = ['DASH_8']) {
  const { rows } = await pool.query(
    `INSERT INTO crew_members (first_name, last_name, type, role, fleets)
     VALUES ('Staff', $1, 'PILOT', 'CAPTAIN', $2::fleet[]) RETURNING id`,
    [last, fleets],
  );
  return rows[0].id;
}

describe('checks shown to a Check Captain, Examiner or Check Cabin Attendant', () => {
  it('are only the open ones assigned to them', async () => {
    const admin = await signIn('hotc@test.local', 'HOTC', []);
    const brett = await signIn('brett@test.local', 'EXAMINER', ['DASH_8'], 'Brett');
    const rod = await signIn('rod@test.local', 'EXAMINER', ['DASH_8'], 'Rod');
    const pilot = await createPilot();

    const make = async (assignedTo) => (await admin.agent.post('/api/checks').send({
      checkType: 'RECURRENT_SIMULATOR', appliesTo: 'PILOT', crewMemberId: pilot, assignedTo, details: { variant: 'PC', date: inDays(3) },
    })).body;
    const forBrett = await make(brett.user.id);
    const forRod = await make(rod.user.id);
    const unassigned = await make(null);

    const ids = async (who, query = '?checkType=RECURRENT_SIMULATOR') => (await who.agent.get(`/api/checks${query}`)).body.map((c) => c.id).sort();
    expect(await ids(brett)).toEqual([forBrett.id]);
    expect(await ids(rod)).toEqual([forRod.id]);
    expect(await ids(admin)).toEqual([forBrett.id, forRod.id, unassigned.id].sort());

    // Not by opening one directly, nor by filling one in, nor from a profile.
    expect((await rod.agent.get(`/api/checks/${forBrett.id}`)).status).toBe(403);
    expect((await rod.agent.get(`/api/checks/${unassigned.id}`)).status).toBe(403);
    expect((await rod.agent.patch(`/api/checks/${forBrett.id}`).send({ details: { fstdNumber: 'x' } })).status).toBe(403);
    expect((await rod.agent.patch(`/api/checks/${unassigned.id}`).send({ details: { fstdNumber: 'x' } })).status).toBe(403);
    expect(await ids(rod, `?crewMemberId=${pilot}`)).toEqual([forRod.id]);

    // The assigned examiner can still open and complete their own.
    expect((await brett.agent.get(`/api/checks/${forBrett.id}`)).status).toBe(200);
    const done = await brett.agent.patch(`/api/checks/${forBrett.id}`).send({ result: 'PASS', completedAt: inDays(-1) });
    expect(done.status).toBe(200);
    // A finished check stays in the person's history for the other examiner.
    expect(await ids(rod, `?crewMemberId=${pilot}`)).toEqual([forBrett.id, forRod.id].sort());
    expect(await ids(rod)).toEqual([forRod.id]);
  });
});

describe('LOFT trainees shown to staff', () => {
  it('are only those of their own kind on their own fleet', async () => {
    const metroPilot = await createTrainee({ lastName: 'Metro', fleet: 'METRO_23' });
    const dashPilot = await createTrainee({ lastName: 'Dash', fleet: 'DASH_8' });
    const dashCa = await createTrainee({ lastName: 'CaDash', type: 'CABIN_ATTENDANT', role: 'CABIN_ATTENDANT', fleet: 'CA_DASH_8' });
    const fokkerCa = await createTrainee({ lastName: 'CaFokker', type: 'CABIN_ATTENDANT', role: 'CABIN_ATTENDANT', fleet: 'CA_FOKKER_100' });

    const list = async (who) => (await who.agent.get('/api/trainees')).body.map((t) => t.id).sort();
    const open = async (who, trainee) => (await who.agent.get(`/api/trainees/${trainee.id}`)).status;
    const all = [metroPilot, dashPilot, dashCa, fokkerCa].map((t) => t.id).sort();

    for (const role of ['HOTC', 'HOFO', 'ALTERNATE', 'FLIGHT_OPS_ADMIN']) {
      expect(await list(await signIn(`${role}@test.local`, role, []))).toEqual(all);
    }

    const metroCaptain = await signIn('metro@test.local', 'TRAINING_CAPTAIN', ['METRO_23']);
    expect(await list(metroCaptain)).toEqual([metroPilot.id]);
    expect(await open(metroCaptain, metroPilot)).toBe(200);
    expect(await open(metroCaptain, dashPilot)).toBe(403);
    expect(await open(metroCaptain, dashCa)).toBe(403);

    const bothFleets = await signIn('both@test.local', 'CC', ['DASH_8', 'METRO_23']);
    expect(await list(bothFleets)).toEqual([metroPilot.id, dashPilot.id].sort());

    const caChecker = await signIn('cac@test.local', 'CA_CHECKER', ['CA_DASH_8']);
    expect(await list(caChecker)).toEqual([dashCa.id]);
    expect(await open(caChecker, fokkerCa)).toBe(403);
    expect(await open(caChecker, dashPilot)).toBe(403);

    // The Cabin Attendant Manager keeps every cabin attendant fleet.
    expect(await list(await signIn('cam@test.local', 'CA_MANAGER', []))).toEqual([dashCa.id, fokkerCa.id].sort());

    // No fleet ticked: nothing, rather than everything.
    expect(await list(await signIn('none@test.local', 'EXAMINER', []))).toEqual([]);
  });
});

describe('Coming Up', () => {
  it('lists everything due in the next 45 days, booked or not, with what has been done', async () => {
    const admin = await signIn('hotc@test.local', 'HOTC', []);
    const pilot = await createPilot('Soon');
    // IPC due in 10 days, with its check form already issued.
    await pool.query('UPDATE crew_members SET seed_ipc_date = $2 WHERE id = $1', [pilot, inDays(10 - 365)]);
    const examiner = await createUser({ email: 'ex@test.local', role: 'EXAMINER', name: 'Brett Harrison' });
    await admin.agent.post('/api/checks').send({
      checkType: 'RECURRENT_SIMULATOR', appliesTo: 'PILOT', crewMemberId: pilot, assignedTo: examiner.id, details: { variant: 'IPC_PC', date: inDays(7) },
    });
    // PC due in 30 days, rostered; one more due in 200 days (left out).
    await pool.query('UPDATE crew_members SET seed_pc_date = $2 WHERE id = $1', [pilot, inDays(30 - 365)]);
    await pool.query(
      `INSERT INTO crew_planned_checks (crew_member_id, check_key, planned_date, rostered) VALUES ($1, 'proficiencyCheck', $2, true)`,
      [pilot, inDays(25)],
    );
    // Two competencies: due in 44 days (in), due in 46 days (out).
    const { rows: [inside] } = await pool.query(`INSERT INTO competency_types (name) VALUES ('Soon Course') RETURNING id`);
    const { rows: [outside] } = await pool.query(`INSERT INTO competency_types (name) VALUES ('Later Course') RETURNING id`);
    await pool.query('INSERT INTO crew_competencies (crew_member_id, competency_type_id, due_date) VALUES ($1, $2, $3), ($1, $4, $5)',
      [pilot, inside.id, inDays(44), outside.id, inDays(46)]);

    const rows = (await admin.agent.get('/api/dashboard/summary')).body.comingUp.filter((r) => r.crewMemberName === 'Staff Soon');
    const by = Object.fromEntries(rows.map((r) => [r.label, r]));
    expect(by['IPC']).toMatchObject({ dueDate: inDays(10), issued: true, assignedToName: 'Brett Harrison', formDate: inDays(7), isCheck: true });
    expect(by['Proficiency Check']).toMatchObject({ dueDate: inDays(30), rostered: true, plannedDate: inDays(25), issued: false });
    expect(by['Soon Course']).toMatchObject({ dueDate: inDays(44), isCheck: false });
    expect(by['Later Course']).toBeUndefined();
    expect(rows.map((r) => r.date)).toEqual([...rows.map((r) => r.date)].sort());
  });
});
