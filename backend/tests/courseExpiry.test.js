// Course expiry = completion date + the course's period; Refresher follows the
// line check; FS Pilot Recurrent is renewed by its form.
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import { createUser, loginAgent } from './helpers.js';
import pool from '../db/pool.js';

const require = createRequire(import.meta.url);
const { addPeriod, planCourse } = require('../src/lib/coursePeriods');
const { localDateString } = require('../src/lib/currency');

const today = localDateString();
const from = (iso, number, unit = 'DAYS') => addPeriod(iso, { number, unit });

describe('course periods', () => {
  it('adds days, months and years, keeping inside the month', () => {
    expect(addPeriod('2026-01-31', { number: 1, unit: 'MONTHS' })).toBe('2026-02-28');
    expect(addPeriod('2028-02-29', { number: 2, unit: 'YEARS' })).toBe('2030-02-28');
    expect(addPeriod('2026-12-25', { number: 10, unit: 'DAYS' })).toBe('2027-01-04');
    expect(addPeriod('2026-08-31', { number: 30, unit: 'MONTHS' })).toBe('2029-02-28');
  });

  it('can give a course a different first period (none is set for DAMP now)', () => {
    const damp = { first_valid_number: 24, first_valid_unit: 'MONTHS', valid_number: 30, valid_unit: 'MONTHS' };
    expect(planCourse(damp, {}, '2026-03-10')).toMatchObject({ due: '2028-03-10', first: true });
    const saved = { completed: '2026-03-10', due: '2028-03-10' };
    expect(planCourse(damp, saved, '2028-02-01')).toMatchObject({ due: '2030-08-01', first: false });
    // Fixing the first course's date keeps it a first course.
    expect(planCourse(damp, saved, '2026-03-12')).toMatchObject({ due: '2028-03-12', first: true });
    expect(planCourse({}, {}, '2026-03-10')).toBeNull();
  });

  it('gives DAMP 30 months every time, and Dangerous Goods 2 years to the end of the month', () => {
    const damp = { valid_number: 30, valid_unit: 'MONTHS' };
    expect(planCourse(damp, {}, '2026-03-10')).toMatchObject({ due: '2028-09-10', first: null });
    expect(planCourse(damp, { completed: '2026-03-10', due: '2028-09-10' }, '2028-08-01')).toMatchObject({ due: '2031-02-01' });
    const dg = { valid_number: 2, valid_unit: 'YEARS', expires_end_of_month: true };
    expect(planCourse(dg, {}, '2026-03-10')).toMatchObject({ due: '2028-03-31', monthEnd: true });
    expect(planCourse(dg, {}, '2026-02-12')).toMatchObject({ due: '2028-02-29' });
    expect(planCourse(dg, {}, '2026-12-31')).toMatchObject({ due: '2028-12-31' });
  });
});

async function hotcAgent() {
  const user = await createUser({ email: 'hotc@test.local', role: 'HOTC', name: 'HOTC' });
  const agent = request.agent(app);
  await loginAgent(agent, 'hotc@test.local');
  return { agent, user };
}

async function createPilot({ userId = null, anchor = null, last = 'Person' } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO crew_members (first_name, last_name, type, role, fleets, user_id, line_check_anchor_date)
     VALUES ('Course', $1, 'PILOT', 'CAPTAIN', ARRAY['DASH_8']::fleet[], $2, $3) RETURNING id`,
    [last, userId, anchor],
  );
  return rows[0].id;
}

// A catalog course by name, created or reset to the period given.
async function course(name, { number = null, unit = null, staffRoles = null } = {}) {
  await pool.query('DELETE FROM competency_types WHERE name = $1', [name]);
  const { rows } = await pool.query(
    'INSERT INTO competency_types (name, valid_number, valid_unit, staff_roles) VALUES ($1, $2, $3, $4::user_role[]) RETURNING id',
    [name, number, unit, staffRoles],
  );
  return rows[0].id;
}

const saved = async (crewId, typeId) => (await pool.query(
  `SELECT to_char(completed_date, 'YYYY-MM-DD') AS completed, to_char(due_date, 'YYYY-MM-DD') AS due,
          to_char(calculated_due_date, 'YYYY-MM-DD') AS calculated, due_override_reason AS why
   FROM crew_competencies WHERE crew_member_id = $1 AND competency_type_id = $2`,
  [crewId, typeId],
)).rows[0];

const setDates = (crewId, typeId, completed, due) => pool.query(
  `INSERT INTO crew_competencies (crew_member_id, competency_type_id, completed_date, due_date) VALUES ($1, $2, $3, $4)
   ON CONFLICT (crew_member_id, competency_type_id) DO UPDATE SET completed_date = $3, due_date = $4`,
  [crewId, typeId, completed, due],
);

describe('saving a course completion', () => {
  it('previews the expiry, and asks for a reason to change it', async () => {
    const { agent } = await hotcAgent();
    const crewId = await createPilot();
    const typeId = await course('Test Goods', { number: 2, unit: 'YEARS' });
    const url = `/api/crew/${crewId}/competencies/${typeId}`;
    const done = from(today, -3);

    const preview = await agent.get(`${url}/expiry?completedDate=${done}`);
    expect(preview.body).toMatchObject({ calculated: true, newDue: from(done, 2, 'YEARS'), currentDue: null });
    expect(await saved(crewId, typeId)).toBeUndefined();

    expect((await agent.post(`${url}/completion`).send({ completedDate: done, dueDate: preview.body.newDue })).status).toBe(200);
    expect(await saved(crewId, typeId)).toEqual({ completed: done, due: preview.body.newDue, calculated: null, why: null });

    const other = from(today, 100);
    expect((await agent.post(`${url}/completion`).send({ completedDate: done, dueDate: other })).status).toBe(400);
    expect((await agent.post(`${url}/completion`).send({ completedDate: done, dueDate: other, reason: 'Card says so' })).status).toBe(200);
    expect(await saved(crewId, typeId)).toMatchObject({ due: other, calculated: preview.body.newDue, why: 'Card says so' });

    expect((await agent.get(`${url}/expiry?completedDate=${from(today, 5)}`)).status).toBe(400);

    await createUser({ email: 'fo@test.local', role: 'FLIGHT_OPS_ADMIN', name: 'Ops' });
    const ops = request.agent(app);
    await loginAgent(ops, 'fo@test.local');
    expect((await ops.get(`${url}/expiry?completedDate=${done}`)).status).toBe(403);
  });

  it('leaves a course with no period to be typed, and checks periods are complete', async () => {
    const { agent } = await hotcAgent();
    const crewId = await createPilot();
    const typeId = await course('Test Card');
    const preview = await agent.get(`/api/crew/${crewId}/competencies/${typeId}/expiry?completedDate=${today}`);
    expect(preview.body).toEqual({ calculated: false });

    expect((await agent.patch(`/api/competency-types/${typeId}`).send({ validNumber: 3 })).status).toBe(400);
    const set = await agent.patch(`/api/competency-types/${typeId}`).send({ validNumber: 18, validUnit: 'MONTHS', firstValidNumber: null, firstValidUnit: null });
    expect(set.body).toMatchObject({ validNumber: 18, validUnit: 'MONTHS' });
  });
});

describe('Refresher Training', () => {
  async function passLineCheck(agent, crewId) {
    const made = await agent.post('/api/checks').send({ checkType: 'PILOT_LINE_CHECK', appliesTo: 'PILOT', crewMemberId: crewId, details: { date: today } });
    expect(made.status).toBe(201);
    const done = await agent.patch(`/api/checks/${made.body.id}`).send({ result: 'PASS', completedAt: today });
    expect(done.status).toBe(200);
  }

  it('takes the line check date, and moves only when that check is passed', async () => {
    const { agent } = await hotcAgent();
    const anchor = from(from(today, -1, 'YEARS'), 10);
    const crewId = await createPilot({ anchor });
    const typeId = await course('Refresher Training');
    const current = from(anchor, 1, 'YEARS');
    const done = from(today, -5);

    const preview = await agent.get(`/api/crew/${crewId}/competencies/${typeId}/expiry?completedDate=${done}`);
    expect(preview.body).toMatchObject({ calculated: true, newDue: current });
    expect((await agent.post(`/api/crew/${crewId}/competencies/${typeId}/completion`).send({ completedDate: done, dueDate: current })).status).toBe(200);

    await passLineCheck(agent, crewId);
    const after = await saved(crewId, typeId);
    const member = await agent.get(`/api/crew/${crewId}`);
    expect(after.due).toBe(localDateString(new Date(member.body.currency.lineCheck.dueDate)));
    expect(after.due > from(today, 300)).toBe(true);
    expect(after.completed).toBe(done);
  });

  it('stays put when no Refresher was done for that line check', async () => {
    const { agent } = await hotcAgent();
    const crewId = await createPilot({ anchor: from(from(today, -1, 'YEARS'), 10) });
    const typeId = await course('Refresher Training');
    // The form can only be booked once Refresher is done; its date is wound back
    // before the check is passed, as when the Refresher was recorded for an older cycle.
    await setDates(crewId, typeId, from(today, -5), from(today, 10));
    const made = await agent.post('/api/checks').send({ checkType: 'PILOT_LINE_CHECK', appliesTo: 'PILOT', crewMemberId: crewId, details: { date: today } });
    expect(made.status).toBe(201);
    await setDates(crewId, typeId, from(today, -400), from(today, 10));
    expect((await agent.patch(`/api/checks/${made.body.id}`).send({ result: 'PASS', completedAt: today })).status).toBe(200);
    expect((await saved(crewId, typeId)).due).toBe(from(today, 10));
  });
});

describe('FS Pilot Recurrent Training', () => {
  async function setUp() {
    const { agent } = await hotcAgent();
    const examiner = await createUser({ email: 'ex@test.local', role: 'EXAMINER', name: 'Examiner' });
    const crewId = await createPilot({ userId: examiner.id });
    await pool.query(`DELETE FROM competency_types WHERE lower(name) IN ('fs pilot recurrent training', 'flight standards pilot recurrent training')`);
    const typeId = await course('FS Pilot Recurrent Training', { number: 1, unit: 'YEARS', staffRoles: ['EXAMINER'] });
    const offer = async (id = crewId) => (await agent.get(`/api/checks/fs-recurrent/offer?crewMemberId=${id}&date=${today}`)).body.offer;
    return { agent, crewId, typeId, offer };
  }

  it('is offered only at the last PC or IPC before it expires', async () => {
    const { crewId, typeId, offer } = await setUp();
    expect(await offer()).toBe(true); // nothing on file
    expect(await offer(await createPilot({ last: 'Line' }))).toBe(false); // not Flight Standards

    await setDates(crewId, typeId, from(today, -270), from(today, 3, 'MONTHS'));
    expect(await offer()).toBe(true); // assumed next session in 6 months is too late
    await setDates(crewId, typeId, from(today, -180), from(today, 6, 'MONTHS'));
    expect(await offer()).toBe(false); // the next one, on the due date, is in time

    await setDates(crewId, typeId, from(today, -270), from(today, 3, 'MONTHS'));
    await pool.query(
      `INSERT INTO crew_planned_checks (crew_member_id, check_key, planned_date) VALUES ($1, 'proficiencyCheck', $2)`,
      [crewId, from(today, 2, 'MONTHS')],
    );
    expect(await offer()).toBe(false); // a booked session before it expires
  });

  it('records the date and a year on when its form is completed', async () => {
    const { agent, crewId, typeId, offer } = await setUp();
    const made = await agent.post('/api/checks').send({ checkType: 'FLIGHT_STANDARDS_RECURRENT_TRAINING', appliesTo: 'PILOT', crewMemberId: crewId, details: { date: today } });
    expect(await offer()).toBe(false); // one already open
    expect((await agent.get(`/api/checks/fs-recurrent/due?date=${today}`)).body).toEqual({ due: from(today, 1, 'YEARS') });
    expect((await agent.patch(`/api/checks/${made.body.id}`).send({ completedAt: today })).status).toBe(200);
    expect(await saved(crewId, typeId)).toMatchObject({ completed: today, due: from(today, 1, 'YEARS') });
  });
});
