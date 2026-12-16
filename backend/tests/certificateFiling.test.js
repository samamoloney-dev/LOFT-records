// Making a certificate out to a crew member and filing it on their profile.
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

describe('certificates for crew members', () => {
  it('lists current crew and files the certificate on their Documents tab', async () => {
    const agent = await signedIn('GROUND_INSTRUCTOR', 'gi@test.local');
    const add = async (last, type, archived) => (await pool.query(
      `INSERT INTO crew_members (first_name, last_name, type, role, fleets, archived)
       VALUES ('Test', $1, $2, $3, '{DASH_8}', $4) RETURNING id`,
      [last, type, type === 'PILOT' ? 'CAPTAIN' : 'CABIN_ATTENDANT', archived],
    )).rows[0].id;
    const id = await add('Able', 'PILOT', false);
    await add('Gone', 'PILOT', true);
    const item = (await pool.query("INSERT INTO certificate_checklist_items (label, sort_order) VALUES ('Dangerous Goods', 999) RETURNING id")).rows[0].id;

    const people = (await agent.get('/api/certificate-checklist/people')).body;
    expect(people.map((p) => p.name)).toEqual(['Test Able']);

    const body = { crewMemberId: id, itemIds: [item], validFrom: '2026-12-16', validTo: null, assessorName: 'A' };
    expect((await agent.post('/api/certificate-checklist/file').send(body)).status).toBe(201);
    expect((await agent.post('/api/certificate-checklist/file').send(body)).status).toBe(201);
    const { rows } = await pool.query('SELECT name, archived FROM crew_documents WHERE crew_member_id = $1 ORDER BY created_at', [id]);
    expect(rows).toEqual([{ name: 'Dangerous Goods', archived: true }, { name: 'Dangerous Goods', archived: false }]);
  });

  it('is closed to staff who cannot issue certificates', async () => {
    const agent = await signedIn('EXAMINER', 'ex@test.local');
    expect((await agent.get('/api/certificate-checklist/people')).status).toBe(403);
    expect((await agent.post('/api/certificate-checklist/file').send({})).status).toBe(403);
  });
});
