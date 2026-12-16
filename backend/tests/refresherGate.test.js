// A pilot's line check cannot be booked until Refresher Training is completed;
// the Refresher row stays on Coming Up, marked completed.
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import pool from '../db/pool.js';
import { createUser, loginAgent } from './helpers.js';

const require = createRequire(import.meta.url);
const { addDays, localDateString } = require('../src/lib/currency');
const inDays = (n) => localDateString(addDays(new Date(), n));

describe('Refresher Training before a line check', () => {
  it('blocks booking a line check until Refresher is completed, then lets it through', async () => {
    await createUser({ email: 'hotc@test.local', role: 'HOTC', name: 'HOTC' });
    const examiner = await createUser({ email: 'ex@test.local', role: 'EXAMINER', name: 'Brett Harrison' });
    const agent = request.agent(app);
    await loginAgent(agent, 'hotc@test.local');
    const { rows: [crew] } = await pool.query(
      `INSERT INTO crew_members (first_name, last_name, type, role, fleets, line_check_anchor_date)
       VALUES ('Line', 'Pilot', 'PILOT', 'CAPTAIN', ARRAY['DASH_8']::fleet[], $1) RETURNING id`,
      [inDays(-300)],
    );
    const { rows: [type] } = await pool.query(`SELECT id FROM competency_types WHERE name = 'Refresher Training' AND archived = false LIMIT 1`);
    const plan = () => agent.put(`/api/crew/${crew.id}/planned-checks/lineCheck`).send({ plannedDate: inDays(20) });
    const form = () => agent.post('/api/checks').send({
      checkType: 'PILOT_LINE_CHECK', appliesTo: 'PILOT', crewMemberId: crew.id, assignedTo: examiner.id, details: { date: inDays(20) },
    });

    const blockedPlan = await plan();
    expect(blockedPlan.status).toBe(400);
    expect(blockedPlan.body.error).toMatch(/Refresher Training must be completed/);
    expect((await form()).status).toBe(400);

    // Done a year ago, before the last line check (the Check to Line): still not done for this one.
    await pool.query('INSERT INTO crew_competencies (crew_member_id, competency_type_id, completed_date, due_date) VALUES ($1, $2, $3, $4)',
      [crew.id, type.id, inDays(-400), inDays(-35)]);
    expect((await plan()).status).toBe(400);

    // Completed after it.
    await pool.query('UPDATE crew_competencies SET completed_date = $3, due_date = $4 WHERE crew_member_id = $1 AND competency_type_id = $2',
      [crew.id, type.id, inDays(-30), inDays(20)]);
    expect((await plan()).status).toBe(200);
    expect((await form()).status).toBe(201);

    // Coming Up keeps the Refresher row, marked completed.
    const rows = (await agent.get('/api/dashboard/summary')).body.comingUp.filter((r) => r.crewMemberName === 'Line Pilot');
    expect(rows.find((r) => r.label === 'Refresher Training')).toMatchObject({ refresherDone: true, dueDate: inDays(20) });
  });
});
