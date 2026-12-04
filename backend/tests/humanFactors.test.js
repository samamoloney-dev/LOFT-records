// Human Factors 1-3: doing any one resets all three, after confirmation.
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import { createUser, loginAgent } from './helpers.js';
import pool from '../db/pool.js';

const require = createRequire(import.meta.url);
const { planHumanFactors, addYears, moduleOf } = require('../src/lib/humanFactors');

const saved = (rows) => Object.fromEntries(rows.map(([n, completed, due]) => [n, { completed, due }]));

describe('Human Factors dates', () => {
  it('follows the worked example: HF1 then HF2', () => {
    const first = planHumanFactors(saved([[1, null, null], [2, null, null], [3, null, null]]), 1, '2025-08-20');
    expect(first.dues).toEqual({ 1: '2028-08-20', 2: '2026-08-20', 3: '2027-08-20' });
    expect(first.outOfOrder).toBeNull();

    const second = planHumanFactors(saved([[1, '2025-08-20', '2028-08-20'], [2, null, '2026-08-20'], [3, null, '2027-08-20']]), 2, '2026-08-18');
    expect(second.dues).toEqual({ 1: '2028-08-18', 2: '2029-08-18', 3: '2027-08-18' });
    expect(second.outOfOrder).toBeNull();
  });

  it('warns when a module is done out of order, and still resets from it', () => {
    const plan = planHumanFactors(saved([[1, '2025-08-20', '2028-08-20'], [2, null, '2026-08-20'], [3, null, '2027-08-20']]), 3, '2026-08-18');
    expect(plan.outOfOrder).toEqual({ module: 2, due: '2026-08-20' });
    expect(plan.dues).toEqual({ 1: '2027-08-18', 2: '2028-08-18', 3: '2029-08-18' });
  });

  it('treats a small change to a date as a correction, not another course', () => {
    const modules = saved([[1, '2025-08-20', '2028-08-20'], [2, '2026-08-18', '2029-08-18'], [3, null, '2027-08-18']]);
    const fix = planHumanFactors(modules, 2, '2026-08-19');
    expect(fix.correction).toBe(true);
    expect(fix.outOfOrder).toBeNull();
  });

  it('keeps following the newest course when an older date is entered', () => {
    const modules = saved([[1, '2025-08-20', '2028-08-18'], [2, '2026-08-18', '2029-08-18'], [3, null, '2027-08-18']]);
    const older = planHumanFactors(modules, 1, '2025-08-15');
    expect(older.olderThanLatest).toBe(true);
    expect(older.latest).toEqual({ module: 2, date: '2026-08-18' });
    expect(older.dues).toEqual({ 1: '2028-08-18', 2: '2029-08-18', 3: '2027-08-18' });
  });

  it('handles 29 February and recognises the module names', () => {
    expect(addYears('2028-02-29', 1)).toBe('2029-02-28');
    expect(addYears('2028-02-29', 4)).toBe('2032-02-29');
    expect(moduleOf('Human Factors - 2')).toBe(2);
    expect(moduleOf('Human Factors Supervisory')).toBeNull();
  });
});

describe('saving a Human Factors completion', () => {
  async function setUp() {
    await pool.query(`DELETE FROM competency_types WHERE name LIKE 'Human Factors - %'`);
    const types = {};
    for (const n of [1, 2, 3]) {
      const { rows } = await pool.query('INSERT INTO competency_types (name) VALUES ($1) RETURNING id', [`Human Factors - ${n}`]);
      types[n] = rows[0].id;
    }
    const { rows: crew } = await pool.query(
      `INSERT INTO crew_members (first_name, last_name, type, role, fleets) VALUES ('Hf', 'Person', 'PILOT', 'CAPTAIN', ARRAY['DASH_8']::fleet[]) RETURNING id`,
    );
    await createUser({ email: 'hotc@test.local', role: 'HOTC', name: 'HOTC' });
    const hotc = request.agent(app);
    await loginAgent(hotc, 'hotc@test.local');
    return { types, hotc, url: `/api/crew/${crew[0].id}/human-factors`, id: crew[0].id };
  }

  const savedDates = async (id) => (await pool.query(
    `SELECT ct.name, to_char(cc.completed_date, 'YYYY-MM-DD') AS completed, to_char(cc.due_date, 'YYYY-MM-DD') AS due,
            to_char(cc.calculated_due_date, 'YYYY-MM-DD') AS calculated, cc.due_override_reason AS why
     FROM crew_competencies cc JOIN competency_types ct ON ct.id = cc.competency_type_id
     WHERE cc.crew_member_id = $1 ORDER BY ct.name`, [id],
  )).rows;

  it('previews, saves all three, and asks for a reason or a check when needed', async () => {
    const { types, hotc, url, id } = await setUp();
    const preview = await hotc.get(`${url}?competencyTypeId=${types[1]}&completedDate=2025-08-20`);
    expect(preview.status).toBe(200);
    const dueDates = Object.fromEntries(preview.body.rows.map((r) => [r.competencyTypeId, r.newDue]));
    expect(await savedDates(id)).toEqual([]);

    expect((await hotc.post(url).send({ competencyTypeId: types[1], completedDate: '2025-08-20', dueDates })).status).toBe(200);
    expect((await savedDates(id)).map((r) => [r.completed, r.due])).toEqual([
      ['2025-08-20', '2028-08-20'], [null, '2026-08-20'], [null, '2027-08-20'],
    ]);

    // HF3 while HF2 is the one due.
    const third = { competencyTypeId: types[3], completedDate: '2026-08-18', dueDates: { [types[1]]: '2027-08-18', [types[2]]: '2028-08-18', [types[3]]: '2029-08-18' } };
    expect((await hotc.post(url).send(third)).status).toBe(409);
    const changed = { ...third, checkedOutOfOrder: true, dueDates: { ...third.dueDates, [types[2]]: '2026-09-30' } };
    expect((await hotc.post(url).send(changed)).status).toBe(400);
    expect((await hotc.post(url).send({ ...changed, reason: 'HF2 booked for September' })).status).toBe(200);
    const rows = await savedDates(id);
    expect(rows[1]).toMatchObject({ due: '2026-09-30', calculated: '2028-08-18', why: 'HF2 booked for September' });
    expect(rows[0]).toMatchObject({ completed: '2025-08-20', due: '2027-08-18', calculated: null });
    expect(rows[2]).toMatchObject({ completed: '2026-08-18', due: '2029-08-18' });

    // Editing that date by hand drops the note about the calculation.
    expect((await hotc.put(`/api/crew/${id}/competencies/${types[2]}`).send({ dueDate: '2026-10-31' })).status).toBe(200);
    expect((await savedDates(id))[1]).toMatchObject({ due: '2026-10-31', calculated: null, why: null });
  });

  it('keeps saved dates to HOTC and HOFO, and refuses future dates', async () => {
    const { types, hotc, url } = await setUp();
    expect((await hotc.get(`${url}?competencyTypeId=${types[1]}&completedDate=2099-01-01`)).status).toBe(400);
    const dueDates = { [types[1]]: '2028-08-20', [types[2]]: '2026-08-20', [types[3]]: '2027-08-20' };
    expect((await hotc.post(url).send({ competencyTypeId: types[1], completedDate: '2025-08-20', dueDates })).status).toBe(200);

    await createUser({ email: 'fo@test.local', role: 'FLIGHT_OPS_ADMIN', name: 'Ops' });
    const ops = request.agent(app);
    await loginAgent(ops, 'fo@test.local');
    expect((await ops.get(`${url}?competencyTypeId=${types[2]}&completedDate=2026-08-18`)).status).toBe(403);
  });
});
