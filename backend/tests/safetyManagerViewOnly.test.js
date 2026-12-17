// The Safety Manager reads check and training records but changes none.
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import pool from '../db/pool.js';
import { createUser, loginAgent } from './helpers.js';

describe('Safety Manager', () => {
  it('can read check forms but not issue, fill in or sign them off', async () => {
    await createUser({ name: 'Safe Manager', email: 'safety-view@test.local', role: 'SAFETY_MANAGER' });
    const agent = request.agent(app);
    await loginAgent(agent, 'safety-view@test.local');
    const crew = (await pool.query(
      "INSERT INTO crew_members (first_name, last_name, type, role, fleets) VALUES ('View', 'Only', 'PILOT', 'CAPTAIN', '{DASH_8}') RETURNING id",
    )).rows[0].id;
    const form = (await pool.query(
      `INSERT INTO checks (crew_member_id, crew_member_name, check_type, applies_to, details)
       VALUES ($1, 'View Only', 'EMERGENCY_PROCEDURES', 'PILOT', '{"date":"2026-12-10"}') RETURNING id`,
      [crew],
    )).rows[0].id;

    expect((await agent.get(`/api/checks/${form}`)).status).toBe(200);
    expect((await agent.patch(`/api/checks/${form}`).send({ overallResult: 'PASS' })).status).toBe(403);
    expect((await agent.post('/api/checks').send({})).status).toBe(403);
    expect((await agent.delete(`/api/checks/${form}`)).status).toBe(403);
    expect((await agent.post(`/api/flights`).send({})).status).toBe(403);
    expect((await agent.post(`/api/ground-school/trainee/${crew}/complete`).send({})).status).toBe(403);
    // Clearance forms are HOTC and HOFO only.
    for (const path of [`/api/crew/${crew}/clearances`, `/api/trainees/${crew}/clearances`]) {
      expect((await agent.post(path).send({ stage: 'LINE_TRAINING' })).status).toBe(403);
      expect((await agent.delete(`${path}/${crew}`)).status).toBe(403);
    }
    // Still an administrator: the form's date can be corrected.
    expect((await agent.patch(`/api/checks/${form}/date`).send({ date: '2026-12-11' })).status).not.toBe(403);
  });
});
