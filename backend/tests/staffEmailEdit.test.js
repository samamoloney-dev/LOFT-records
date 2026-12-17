// FS Staff email addresses can be edited (they are also the login).
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import { createUser, loginAgent } from './helpers.js';

describe('Editing a staff email', () => {
  it('changes it, refuses a duplicate, and keeps top-role emails to HOTC/HOFO', async () => {
    const hotc = await createUser({ name: 'Email Hotc', email: 'email-hotc@test.local', role: 'HOTC' });
    const alt = await createUser({ name: 'Email Alt', email: 'email-alt@test.local', role: 'ALTERNATE' });
    const ex = await createUser({ name: 'Email Ex', email: 'email-ex@test.local', role: 'EXAMINER' });
    const exId = ex.id ?? ex.user?.id;
    const hotcId = hotc.id ?? hotc.user?.id;

    const boss = request.agent(app);
    await loginAgent(boss, 'email-hotc@test.local');
    const res = await boss.patch(`/api/users/${exId}`).send({ email: 'new-ex@test.local' });
    expect(res.status).toBe(200);
    expect(res.body.email).toBe('new-ex@test.local');
    expect((await boss.patch(`/api/users/${exId}`).send({ email: 'email-alt@test.local' })).status).toBe(409);

    const alternate = request.agent(app);
    await loginAgent(alternate, 'email-alt@test.local');
    expect((await alternate.patch(`/api/users/${exId}`).send({ email: 'again-ex@test.local' })).status).toBe(200);
    expect((await alternate.patch(`/api/users/${hotcId}`).send({ email: 'x@test.local' })).status).toBe(403);
  });
});
