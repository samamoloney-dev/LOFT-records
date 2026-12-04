// A pilot whose sim form has been created must not read as unbooked on the
// IPC/PC Spacing report (creating the form removes the planned date).
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import { createUser, loginAgent } from './helpers.js';
import pool from '../db/pool.js';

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
});
