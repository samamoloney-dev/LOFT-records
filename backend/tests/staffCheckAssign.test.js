// Assigning an FS staff competency check to the person who is to conduct it.
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import { createUser, loginAgent } from './helpers.js';
import pool from '../db/pool.js';

async function signedIn(role, email) {
  await createUser({ name: `${role} Person`, email, role });
  const agent = request.agent(app);
  await loginAgent(agent, email);
  const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  return { agent, id: rows[0].id };
}

describe('assigning staff competency checks', () => {
  it('lets Flight Ops Admin assign, and the assessor sees and fills it in', async () => {
    const foa = await signedIn('FLIGHT_OPS_ADMIN', 'sc-foa@test.local');
    const examiner = await signedIn('EXAMINER', 'sc-ex@test.local');
    const captain = await signedIn('TRAINING_CAPTAIN', 'sc-tc@test.local');
    const simOnly = await signedIn('SIMULATOR_ONLY', 'sc-sim@test.local');

    for (const [path, candidate] of [['personnel-checks', captain.id], ['instructor-checks', simOnly.id]]) {
      // Not to someone who cannot assess it, and not to the candidate.
      expect((await foa.agent.post(`/api/${path}`).send({ userId: candidate, assignedTo: captain.id })).status).toBe(400);
      const made = await foa.agent.post(`/api/${path}`).send({ userId: candidate });
      expect(made.status).toBe(201);
      const url = `/api/${path}/${made.body.id}`;
      const given = await foa.agent.patch(url).send({ assignedTo: examiner.id });
      expect(given.status).toBe(200);
      expect(given.body.assignedToName).toBe('EXAMINER Person');
      expect(given.body.assessorId).toBe(examiner.id);
      // Flight Ops Admin assigns but does not fill in; only admins assign.
      expect((await foa.agent.patch(url).send({ items: {} })).status).toBe(403);
      expect((await examiner.agent.patch(url).send({ assignedTo: null })).status).toBe(403);
      expect((await examiner.agent.patch(url).send({ items: {} })).status).toBe(200);
    }

    const mine = (await examiner.agent.get('/api/checks/assigned-to-me/staff')).body;
    expect(mine.map((c) => c.kind).sort()).toEqual(['gic', 'pac']);
    expect((await examiner.agent.get('/api/checks/assigned-to-me')).body.tops.staff).toBe(2);
  });
});
