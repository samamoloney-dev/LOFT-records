// A pilot whose sim form has been created must not read as unbooked on the
// IPC/PC Spacing report (creating the form removes the planned date).
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import { createUser, loginAgent } from './helpers.js';
import pool from '../db/pool.js';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { addMonths, localDateString } = require('../src/lib/currency');
const monthsFromToday = (n) => localDateString(addMonths(new Date(), n));
const daysApart = (a, b) => Math.abs(Date.parse(String(a).slice(0, 10)) - Date.parse(String(b).slice(0, 10))) / 86400000;

describe('IPC/PC spacing', () => {
  it('reports an open sim form, and drops it once completed', async () => {
    await createUser({ email: 'hotc@test.local', role: 'HOTC', name: 'HOTC' });
    const agent = request.agent(app);
    await loginAgent(agent, 'hotc@test.local');
    const { rows } = await pool.query(
      `INSERT INTO crew_members (first_name, last_name, type, role, fleets)
       VALUES ('Sim', 'Booked', 'PILOT', 'CAPTAIN', ARRAY['METRO_23']::fleet[]) RETURNING id`,
    );
    const crewId = rows[0].id;
    const row = async () => (await agent.get('/api/planning/ipc-pc-spacing')).body.find((r) => r.crewMemberId === crewId);

    expect(await row()).toMatchObject({ ipcForm: null, pcForm: null });
    const made = await agent.post('/api/checks').send({
      checkType: 'RECURRENT_SIMULATOR', appliesTo: 'PILOT', crewMemberId: crewId, details: { variant: 'IPC_PC', date: '2026-01-15' },
    });
    expect(made.status).toBe(201);
    expect(await row()).toMatchObject({ ipcForm: { date: '2026-01-15', examiner: null }, pcForm: null });

    expect((await agent.patch(`/api/checks/${made.body.id}`).send({ result: 'PASS', completedAt: '2026-01-15' })).status).toBe(200);
    expect(await row()).toMatchObject({ ipcForm: null });
  });

  // CASR 121.575: the next proficiency check is due within 8 months of the last
  // one, which can fall before the PC's own 12 months. The main screens show it.
  it('brings the PC due date forward when the two checks are close together, but not in the normal cadence', async () => {
    await createUser({ email: 'hotc2@test.local', role: 'HOTC', name: 'HOTC' });
    const agent = request.agent(app);
    await loginAgent(agent, 'hotc2@test.local');
    const make = async (last, ipc, pc) => (await pool.query(
      `INSERT INTO crew_members (first_name, last_name, type, role, fleets, seed_ipc_date, seed_pc_date)
       VALUES ('Chain', $1, 'PILOT', 'CAPTAIN', ARRAY['DASH_8']::fleet[], $2, $3) RETURNING id`, [last, ipc, pc],
    )).rows[0].id;
    const early = await make('Early', monthsFromToday(-6), monthsFromToday(-4));
    const normal = await make('Normal', monthsFromToday(-7), monthsFromToday(-1));
    const pcDue = async (id) => (await agent.get(`/api/crew/${id}`)).body.currency.proficiencyCheck;

    const e = await pcDue(early);
    expect(daysApart(e.dueDate, monthsFromToday(4))).toBeLessThanOrEqual(1); // PC + 8 months, not PC + 365 days
    expect(e.note).toMatch(/8 months/);
    const n = await pcDue(normal);
    expect(daysApart(n.dueDate, monthsFromToday(11))).toBeLessThanOrEqual(2); // unchanged: PC + 365 days
    expect(n.note).toBeNull();
  });
});
