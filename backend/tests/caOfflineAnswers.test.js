import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import pool from '../db/pool.js';
import { createUser, createTrainee, loginAgent } from './helpers.js';

// A discussion answer filled in on an aircraft without signal reaches the server
// later and must keep the date it was given.
const migration = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations', '0144_ca_line_training_record.sql'), 'utf8');
beforeEach(() => pool.query(migration.slice(migration.indexOf('INSERT INTO syllabus_items'))));

describe('discussion answers sent late', () => {
  async function setup() {
    await createUser({ name: 'Cara Trainer', email: 'cara@test.local', role: 'CA_TRAINER' });
    const agent = request.agent(app);
    await loginAgent(agent, 'cara@test.local');
    const trainee = await createTrainee({ firstName: 'Casey', type: 'CABIN_ATTENDANT', role: 'CABIN_ATTENDANT', fleet: 'CA_DASH_8' });
    const record = (await agent.get(`/api/ca-training/trainee/${trainee.id}`)).body;
    return { agent, trainee, item: record.discussion[0] };
  }
  const answered = async (agent, traineeId) => (await agent.get(`/api/ca-training/trainee/${traineeId}`)).body.discussion[0];

  it('keeps the time the answer was really given and says so in the audit log', async () => {
    const { agent, trainee, item } = await setup();
    const given = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
    const res = await agent.put(`/api/ca-training/trainee/${trainee.id}/discussion/${item.id}`).send({ result: 'SATISFACTORY', answeredAt: given });
    expect(res.status).toBe(200);
    expect(new Date((await answered(agent, trainee.id)).completedAt).toISOString()).toBe(given);
    const { rows } = await pool.query("SELECT description FROM audit_log WHERE target_table = 'syllabus_progress' ORDER BY timestamp DESC LIMIT 1");
    expect(rows[0].description).toContain('filled in offline');
  });

  it('never accepts a time in the future', async () => {
    const { agent, trainee, item } = await setup();
    const future = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();
    await agent.put(`/api/ca-training/trainee/${trainee.id}/discussion/${item.id}`).send({ result: 'NA', answeredAt: future });
    expect(new Date((await answered(agent, trainee.id)).completedAt).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('is the same as before when no time is sent', async () => {
    const { agent, trainee, item } = await setup();
    await agent.put(`/api/ca-training/trainee/${trainee.id}/discussion/${item.id}`).send({ result: 'SATISFACTORY' });
    expect(Date.now() - new Date((await answered(agent, trainee.id)).completedAt).getTime()).toBeLessThan(60000);
  });

  it('sending the same change twice leaves one answer', async () => {
    const { agent, trainee, item } = await setup();
    const body = { result: 'SATISFACTORY', comment: 'Done', answeredAt: new Date(Date.now() - 60000).toISOString() };
    await agent.put(`/api/ca-training/trainee/${trainee.id}/discussion/${item.id}`).send(body);
    const second = await agent.put(`/api/ca-training/trainee/${trainee.id}/discussion/${item.id}`).send(body);
    expect(second.status).toBe(200);
    expect(second.body.discussion.filter((d) => d.result).length).toBe(1);
  });
});
