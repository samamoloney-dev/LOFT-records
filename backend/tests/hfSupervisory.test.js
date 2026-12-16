// Human Factors Supervisory is asked of everyone who trains or checks, pilots
// and cabin crew, and of nobody else.
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import { createUser, loginAgent } from './helpers.js';
import pool from '../db/pool.js';

async function attendant(last, userId = null) {
  const { rows } = await pool.query(
    `INSERT INTO crew_members (first_name, last_name, type, role, fleets, user_id)
     VALUES ('Hf', $1, 'CABIN_ATTENDANT', 'CABIN_ATTENDANT', ARRAY['CA_DASH_8']::fleet[], $2) RETURNING id`,
    [last, userId],
  );
  return rows[0].id;
}

describe('Human Factors Supervisory audience', () => {
  it('reaches cabin attendant training staff but not other cabin attendants', async () => {
    await createUser({ email: 'hf-hotc@test.local', role: 'HOTC', name: 'HOTC' });
    const trainer = await createUser({ email: 'hf-ca@test.local', role: 'CA_TRAINER', name: 'CA Trainer' });
    const agent = request.agent(app);
    await loginAgent(agent, 'hf-hotc@test.local');

    // The course was added in the app, not by a migration: set it up as it was,
    // then run the migration that widens it.
    await pool.query(
      `INSERT INTO competency_types (name, applies_to, staff_roles)
       VALUES ('Human Factors Supervisory', 'PILOT', ARRAY['EXAMINER','CC','TRAINING_CAPTAIN']::user_role[])`,
    );
    await pool.query(readFileSync(new URL('../db/migrations/0143_hf_supervisory_all_training_staff.sql', import.meta.url), 'utf8'));

    const names = async (crewId) => (await agent.get(`/api/crew/${crewId}/competencies`)).body.map((c) => c.name);
    expect(await names(await attendant('Trainer', trainer.id))).toContain('Human Factors Supervisory');
    expect(await names(await attendant('Line'))).not.toContain('Human Factors Supervisory');

    // The course can still be edited with every role it now holds.
    const { rows } = await pool.query("SELECT id FROM competency_types WHERE name = 'Human Factors Supervisory'");
    const res = await agent.patch(`/api/competency-types/${rows[0].id}`).send({
      staffRoles: ['EXAMINER', 'CC', 'TRAINING_CAPTAIN', 'SIMULATOR_ONLY', 'CA_CHECKER', 'CA_TRAINER', 'CA_MANAGER', 'GROUND_INSTRUCTOR'],
    });
    expect(res.status).toBe(200);
  });
});
