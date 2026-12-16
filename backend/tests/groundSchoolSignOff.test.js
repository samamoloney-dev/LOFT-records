// Ticking a ground school item records who did it; the ruled items stay ruled.
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import pool from '../db/pool.js';
import { createUser, loginAgent } from './helpers.js';

async function signedIn(role, email) {
  await createUser({ name: `${role} Person`, email, role });
  const agent = request.agent(app);
  await loginAgent(agent, email);
  return agent;
}

describe('ground school sign-off', () => {
  it('records the logged-in user, keeps the rules and allows an undo', async () => {
    const hotc = await signedIn('HOTC', 'gs-hotc@test.local');
    const ground = await signedIn('GROUND_INSTRUCTOR', 'gs-gi@test.local');
    const trainee = (await pool.query(
      "INSERT INTO trainees (first_name, last_name, type, role, fleet, phase) VALUES ('Gee', 'Ess', 'PILOT', 'FIRST_OFFICER', 'DASH_8', 1) RETURNING id",
    )).rows[0].id;
    const add = async (category) => (await pool.query(
      "INSERT INTO ground_school_items (fleet, category, description) VALUES ('DASH_8', $1, $1 || ' item') RETURNING id",
      [category],
    )).rows[0].id;
    const course = await add('Course');
    const ruled = await add('Pre-Simulator Assessment');
    const url = `/api/ground-school/trainee/${trainee}`;
    const row = async () => (await hotc.get(url)).body.find((i) => i.id === course);

    expect((await hotc.post(`${url}/complete`).send({ groundSchoolItemId: course })).status).toBe(200);
    expect((await row()).signedOffByName).toBe('HOTC Person');
    expect((await ground.post(`${url}/complete`).send({ groundSchoolItemId: ruled })).status).toBe(403);
    expect((await ground.delete(`${url}/complete/${course}`)).status).toBe(403);
    expect((await hotc.delete(`${url}/complete/${course}`)).status).toBe(204);
    expect((await row()).completedAt).toBeNull();
  });
});
