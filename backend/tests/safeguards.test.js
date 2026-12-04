// The protections and fixes from the November 2026 debug pass. Several of them
// cannot safely be tried on the live system (they guard real accounts), so this
// is where they are proven.
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import { createUser, createTrainee, loginAgent } from './helpers.js';
import pool from '../db/pool.js';

async function signedIn(role, email, name) {
  const user = await createUser({ email, role, name: name || role });
  const agent = request.agent(app);
  await loginAgent(agent, email);
  return { user, agent };
}

const PDF = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 test').toString('base64')}`;
const WEB_PAGE = `data:text/html;base64,${Buffer.from('<b>x</b>').toString('base64')}`;

describe('staff account protection', () => {
  it('stops an Alternate or Flight Ops Admin creating, promoting to, or taking over a top role', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    for (const role of ['ALTERNATE', 'FLIGHT_OPS_ADMIN']) {
      const admin = await signedIn(role, `${role.toLowerCase()}@test.local`);
      const create = await admin.agent.post('/api/users').send({ name: 'New Boss', email: `boss.${role}@test.local`, password: 'password123', role: 'HOFO' });
      expect(create.status, `${role} create`).toBe(403);
      expect((await admin.agent.patch(`/api/users/${admin.user.id}`).send({ role: 'HOTC' })).status, `${role} self-promote`).toBe(403);
      expect((await admin.agent.patch(`/api/users/${hotc.user.id}`).send({ role: 'EXAMINER' })).status, `${role} demote`).toBe(403);
      expect((await admin.agent.delete(`/api/users/${hotc.user.id}`)).status, `${role} delete`).toBe(403);
    }
    const flightOps = request.agent(app);
    await loginAgent(flightOps, 'flight_ops_admin@test.local');
    expect((await flightOps.post(`/api/users/${hotc.user.id}/reset-password`).send({ newPassword: 'newpassword1' })).status).toBe(403);
  });

  it('still lets ordinary staff be managed, and lets HOTC manage top roles', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const alternate = await signedIn('ALTERNATE', 'alt@test.local');
    const examiner = await createUser({ email: 'ex@test.local', role: 'EXAMINER' });
    expect((await alternate.agent.patch(`/api/users/${examiner.id}`).send({ role: 'TRAINING_CAPTAIN' })).status).toBe(200);
    expect((await hotc.agent.patch(`/api/users/${examiner.id}`).send({ role: 'HOFO' })).status).toBe(200);
  });

  it('never lets anyone delete themselves or the only HOTC', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const hofo = await signedIn('HOFO', 'hofo@test.local');
    expect((await hotc.agent.delete(`/api/users/${hotc.user.id}`)).status).toBe(400);
    expect((await hofo.agent.delete(`/api/users/${hotc.user.id}`)).status).toBe(400);
  });
});

describe('signing PINs', () => {
  it('lets staff create only their own PIN', async () => {
    const examiner = await signedIn('EXAMINER', 'ex@test.local');
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const body = (personId) => ({ personType: 'user', personId, pin: '1234', confirmPin: '1234' });
    expect((await examiner.agent.post('/api/signatures/set').send(body(hotc.user.id))).status).toBe(403);
    expect((await hotc.agent.post('/api/signatures/set').send(body(examiner.user.id))).status).toBe(403);
    expect((await examiner.agent.post('/api/signatures/set').send(body(examiner.user.id))).status).toBe(200);
  });
});

describe('LOFT flight signatures', () => {
  it('keeps when each was signed, and lets a signature be cleared', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const trainee = await createTrainee({});
    const flight = await hotc.agent.post('/api/flights').send({ traineeId: trainee.id, date: '2026-03-01', hours: 2 });
    expect(flight.status).toBe(201);
    const url = `/api/flights/${flight.body.id}`;
    const signed = await hotc.agent.patch(url).send({ candidateSignature: 'Test Trainee', candidateSignatureAt: '2026-03-01T04:00:00.000Z' });
    expect(signed.status).toBe(200);
    expect(new Date(signed.body.candidateSignatureAt).toISOString()).toBe('2026-03-01T04:00:00.000Z');
    const cleared = await hotc.agent.patch(url).send({ candidateSignature: null, candidateSignatureAt: null });
    expect(cleared.body.candidateSignature).toBeNull();
    expect(cleared.body.candidateSignatureAt).toBeNull();
  });
});

describe('new syllabus', () => {
  it('can start with its own copy of the fleet\'s standard LOFT and discussion items', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const standard = async () => (await hotc.agent.get('/api/syllabus/items')).body.filter((i) => i.fleet === 'DASH_8');
    // The test database starts with no items.
    for (const [section, description, fleet] of [['SYLLABUS', 'Engine start', 'DASH_8'], ['DISCUSSION', 'Fuel policy', 'DASH_8'], ['SYLLABUS', 'Another fleet item', 'METRO_23']]) {
      const added = await hotc.agent.post('/api/syllabus/items').send({ fleet, roleScope: 'BOTH', phase: 1, category: 'General', section, description, notes: 'Note' });
      expect(added.status).toBe(201);
    }
    const before = await standard();
    expect(before.length).toBeGreaterThan(0);

    const res = await hotc.agent.post('/api/syllabi').send({ name: `Copy test ${Date.now()}`, fleet: 'DASH_8', copyStandard: true });
    expect(res.status).toBe(201);
    expect(res.body.copied.loft + res.body.copied.discussion).toBe(before.length);

    const copies = (await hotc.agent.get(`/api/syllabus/items?syllabusId=${res.body.id}`)).body;
    const content = (list) => list.map((i) => JSON.stringify([i.fleet, i.roleScope, i.phase, i.category, i.section, i.description, i.notes, i.required])).sort();
    expect(content(copies)).toEqual(content(before));

    // Removing a copy leaves the standard item alone.
    expect((await hotc.agent.delete(`/api/syllabus/items/${copies[0].id}`)).status).toBe(204);
    expect((await standard()).length).toBe(before.length);

    const empty = await hotc.agent.post('/api/syllabi').send({ name: `Empty test ${Date.now()}`, fleet: 'DASH_8' });
    expect((await hotc.agent.get(`/api/syllabus/items?syllabusId=${empty.body.id}`)).body).toEqual([]);
  });
});

describe('completed checks', () => {
  it('refuses a future completion date, then locks the completed check to admins', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const examiner = await signedIn('EXAMINER', 'ex@test.local');
    const check = await hotc.agent.post('/api/checks').send({ checkType: 'RECURRENT_SIMULATOR', appliesTo: 'PILOT', assignedTo: examiner.user.id, details: { variant: 'PC' } });
    expect(check.status).toBe(201);
    const url = `/api/checks/${check.body.id}`;

    expect((await examiner.agent.patch(url).send({ result: 'PASS', completedAt: '2099-01-01' })).status).toBe(400);
    expect((await examiner.agent.patch(url).send({ result: 'PASS', completedAt: '2026-03-05' })).status).toBe(200);
    expect((await examiner.agent.patch(url).send({ result: 'FAIL' })).status).toBe(403);
    expect((await examiner.agent.patch(url).send({ details: { examinerComments: 'changed later' } })).status).toBe(403);
    expect((await hotc.agent.patch(url).send({ details: { examinerComments: 'admin correction' } })).status).toBe(200);
  });
});

describe('amending the date on an open form', () => {
  async function openCheck(hotc, examiner, checkType = 'RECURRENT_SIMULATOR') {
    const res = await hotc.agent.post('/api/checks').send({ checkType, appliesTo: 'PILOT', assignedTo: examiner.user.id, details: { variant: 'IPC_PC', name: 'Test Candidate', date: '2026-03-01' } });
    expect(res.status).toBe(201);
    return res.body;
  }

  it('is for HOTC, HOFO, Flight Ops Admin and the Safety Manager only', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const examiner = await signedIn('EXAMINER', 'ex@test.local');
    const check = await openCheck(hotc, examiner);
    const url = `/api/checks/${check.id}/date`;
    for (const [i, role] of ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'SAFETY_MANAGER'].entries()) {
      const who = await signedIn(role, `amend${i}@test.local`);
      expect((await who.agent.patch(url).send({ date: `2026-03-0${i + 2}` })).status, role).toBe(200);
      expect((await who.agent.get('/api/checks/open-dates')).body.map((c) => c.id), role).toContain(check.id);
    }
    const alternate = await signedIn('ALTERNATE', 'alt@test.local');
    for (const who of [alternate, examiner]) {
      expect((await who.agent.patch(url).send({ date: '2026-03-20' })).status).toBe(403);
      expect((await who.agent.get('/api/checks/open-dates')).status).toBe(403);
    }
  });

  it('lets Flight Ops Admin change the date without opening the form up to them', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const examiner = await signedIn('EXAMINER', 'ex@test.local');
    const flightOps = await signedIn('FLIGHT_OPS_ADMIN', 'fo@test.local');
    const check = await openCheck(hotc, examiner);
    expect((await flightOps.agent.patch(`/api/checks/${check.id}/date`).send({ date: '2026-03-09' })).status).toBe(200);
    expect((await flightOps.agent.get(`/api/checks/${check.id}`)).status).toBe(403);
    expect((await flightOps.agent.patch(`/api/checks/${check.id}`).send({ result: 'PASS' })).status).toBe(403);
    const listed = (await flightOps.agent.get('/api/checks/open-dates')).body.find((c) => c.id === check.id);
    expect(Object.keys(listed).sort()).toEqual(['appliesTo', 'assessor', 'date', 'id', 'label', 'name']);
  });

  it('refuses impossible dates, finalised forms, and unknown forms', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const examiner = await signedIn('EXAMINER', 'ex@test.local');
    const check = await openCheck(hotc, examiner);
    const url = `/api/checks/${check.id}/date`;
    for (const date of ['2026-04-31', '31/03/2026', '', '20226-03-01']) {
      expect((await hotc.agent.patch(url).send({ date })).status, date).toBe(400);
    }
    expect((await hotc.agent.patch('/api/checks/00000000-0000-0000-0000-000000000000/date').send({ date: '2026-03-09' })).status).toBe(404);
    expect((await examiner.agent.patch(`/api/checks/${check.id}`).send({ result: 'PASS', completedAt: '2026-03-01' })).status).toBe(200);
    expect((await hotc.agent.patch(url).send({ date: '2026-03-09' })).status).toBe(409);
    expect((await hotc.agent.get('/api/checks/open-dates')).body.map((c) => c.id)).not.toContain(check.id);
  });

  it('treats a form with a result as submitted, even with no completion date', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const examiner = await signedIn('EXAMINER', 'ex@test.local');
    const check = await openCheck(hotc, examiner);
    expect((await examiner.agent.patch(`/api/checks/${check.id}`).send({ result: 'PASS' })).status).toBe(200);
    expect((await hotc.agent.patch(`/api/checks/${check.id}/date`).send({ date: '2026-03-09' })).status).toBe(409);
    expect((await hotc.agent.get('/api/checks/open-dates')).body.map((c) => c.id)).not.toContain(check.id);
  });

  // The examiner's screen was opened before the date was changed and still
  // holds the old one.
  it('is not undone by a screen that was already open', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const examiner = await signedIn('EXAMINER', 'ex@test.local');
    const check = await openCheck(hotc, examiner);
    const url = `/api/checks/${check.id}`;
    expect((await hotc.agent.patch(`${url}/date`).send({ date: '2026-03-15' })).status).toBe(200);

    const save = await examiner.agent.patch(url).send({ details: { ...check.details, examinerComments: 'typed on the old screen' } });
    expect(save.status).toBe(200);
    expect(save.body.details.date).toBe('2026-03-15');
    expect(save.body.details.examinerComments).toBe('typed on the old screen');
    expect(save.body.details.dateAmended.to).toBe('2026-03-15');

    const done = await examiner.agent.patch(url).send({ result: 'PASS', completedAt: check.details.date });
    expect(done.status).toBe(200);
    expect(done.body.completedAt.slice(0, 10)).toBe('2026-03-15');

    // Once finalised, an admin's own correction is taken as sent.
    const fix = await hotc.agent.patch(url).send({ completedAt: '2026-03-16', details: { date: '2026-03-16' } });
    expect(fix.body.completedAt.slice(0, 10)).toBe('2026-03-16');
    expect(fix.body.details.date).toBe('2026-03-16');
  });

  it('keeps a form with a future amended date from being completed', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const examiner = await signedIn('EXAMINER', 'ex@test.local');
    const check = await openCheck(hotc, examiner);
    expect((await hotc.agent.patch(`/api/checks/${check.id}/date`).send({ date: '2099-01-01' })).status).toBe(200);
    expect((await examiner.agent.patch(`/api/checks/${check.id}`).send({ result: 'PASS', completedAt: '2026-03-01' })).status).toBe(400);
  });
});

describe('trainee records', () => {
  it('shows a trainee login only its own record, and keeps editing to admins', async () => {
    const mine = await createTrainee({ lastName: 'Mine' });
    const theirs = await createTrainee({ lastName: 'Theirs' });
    const login = await createUser({ email: 'trainee@test.local', role: 'TRAINEE' });
    await pool.query('UPDATE trainees SET user_id = $1 WHERE id = $2', [login.id, mine.id]);
    const trainee = request.agent(app);
    await loginAgent(trainee, 'trainee@test.local');

    const list = await trainee.get('/api/trainees');
    expect(list.body.map((t) => t.id)).toEqual([mine.id]);
    expect((await trainee.get(`/api/trainees/${theirs.id}`)).status).toBe(403);

    const examiner = await signedIn('EXAMINER', 'ex@test.local');
    expect((await examiner.agent.patch(`/api/trainees/${mine.id}`).send({ lastName: 'Changed' })).status).toBe(403);
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    expect((await hotc.agent.patch(`/api/trainees/${mine.id}`).send({ lastName: 'Changed' })).status).toBe(200);
  });
});

describe('crew files and medicals', () => {
  async function addPilot(agent) {
    const res = await agent.post('/api/crew').send({ firstName: 'Test', lastName: 'Pilot', type: 'PILOT', role: 'CAPTAIN', fleets: ['DASH_8'], arn: '123456' });
    expect(res.status).toBe(201);
    return res.body;
  }

  it('files only PDFs and photos', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const pilot = await addPilot(hotc.agent);
    const upload = (fileData) => hotc.agent.post(`/api/crew/${pilot.id}/documents`).send({ name: 'Licence', fileName: 'f', fileData });
    expect((await upload(WEB_PAGE)).status).toBe(400);
    expect((await upload(PDF)).status).toBe(201);
  });

  // The list used to leave "reason" out, so the screen sent it back blank on
  // the next save and the saved reason was lost.
  it('returns the saved reason, so saving the row again keeps it', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const pilot = await addPilot(hotc.agent);
    const list = async () => (await hotc.agent.get(`/api/crew/${pilot.id}/competencies`)).body;
    // What the screen does: send the row it was given back, with one change.
    const resend = (row, change) => ({
      completedDate: row.completedDate, dueDate: row.dueDate, plannedDate: row.plannedDate,
      na: row.na || false, courseSent: row.courseSent || false, reason: row.reason || null, ...change,
    });

    // Any ordinary course from the list (not one with its own date rules).
    const catalog = (await list()).find((c) => c.competencyTypeId && !['Medical', 'Refresher Training'].includes(c.name));
    expect(catalog).toBeDefined();
    const catalogUrl = `/api/crew/${pilot.id}/competencies/${catalog.competencyTypeId}`;
    expect((await hotc.agent.put(catalogUrl).send({ completedDate: '2024-03-05', dueDate: '2026-03-05', reason: 'Sick Leave' })).status).toBe(200);
    let row = (await list()).find((c) => c.name === catalog.name);
    expect(row.reason).toBe('Sick Leave');
    expect((await hotc.agent.put(catalogUrl).send(resend(row, { plannedDate: '2026-12-01' }))).status).toBe(200);
    row = (await list()).find((c) => c.name === catalog.name);
    expect(row.reason).toBe('Sick Leave');

    // One-off competencies come from the second half of the same list.
    const added = await hotc.agent.post(`/api/crew/${pilot.id}/competencies/ad-hoc`).send({ name: 'One-off course', completedDate: '2024-03-05', dueDate: '2025-03-05', reason: 'Personal Leave' });
    expect(added.status).toBe(201);
    row = (await list()).find((c) => c.name === 'One-off course');
    expect(row.reason).toBe('Personal Leave');
    const url = `/api/crew/${pilot.id}/competencies/ad-hoc/${row.id}`;
    expect((await hotc.agent.put(url).send({ name: row.name, completedDate: row.completedDate, dueDate: row.dueDate, plannedDate: '2026-12-01', reason: row.reason || null })).status).toBe(200);
    expect((await list()).find((c) => c.name === 'One-off course').reason).toBe('Personal Leave');
  });

  it('clears the planned medical date when the medical is renewed', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const pilot = await addPilot(hotc.agent);
    const rows = await hotc.agent.get(`/api/crew/${pilot.id}/competencies`);
    const medical = rows.body.find((c) => c.name === 'Medical');
    const url = `/api/crew/${pilot.id}/competencies/${medical.competencyTypeId}`;
    const current = { completedDate: '2025-06-01', dueDate: '2026-06-01' };

    const planned = await hotc.agent.put(url).send({ ...current, plannedDate: '2026-05-20' });
    expect(planned.status).toBe(200);
    expect(planned.body.plannedDate).not.toBeNull();
    // The screen sends the whole row back, old planned date included.
    const renewed = await hotc.agent.put(url).send({ completedDate: '2026-05-20', dueDate: '2027-05-20', plannedDate: '2026-05-20' });
    expect(renewed.status).toBe(200);
    expect(renewed.body.plannedDate).toBeNull();
    expect((await hotc.agent.put(url).send({ completedDate: '2099-01-01', dueDate: '2100-01-01' })).status).toBe(400);
  });
});

describe('bad requests', () => {
  it('answers a malformed id or body with a 400, not a server error', async () => {
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    expect((await hotc.agent.get('/api/crew/not-a-uuid')).status).toBe(400);
    expect((await hotc.agent.get('/api/crew?type=BOGUS')).status).toBe(400);
    const badJson = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{bad');
    expect(badJson.status).toBe(400);
  });
});

describe('rostering feed', () => {
  it('is off without a key, refuses a wrong key, and never sends a stand-in expiry date', async () => {
    delete process.env.ROSTERING_API_KEY;
    expect((await request(app).get('/api/rostering/competencies')).status).toBe(503);

    process.env.ROSTERING_API_KEY = 'test-only-rostering-key-0123456789abcdef';
    expect((await request(app).get('/api/rostering/competencies').set('X-API-Key', 'wrong-key-wrong-key-wrong-key-wrong')).status).toBe(401);
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    await hotc.agent.post('/api/crew').send({ firstName: 'Test', lastName: 'Pilot', type: 'PILOT', role: 'CAPTAIN', fleets: ['DASH_8'], arn: '123456' });
    const feed = await request(app).get('/api/rostering/competencies').set('X-API-Key', process.env.ROSTERING_API_KEY);
    expect(feed.status).toBe(200);
    expect(feed.body.items.length).toBeGreaterThan(0);
    expect(feed.body.items.every((i) => !i.dueDate || i.dueDate < '2061')).toBe(true);
    delete process.env.ROSTERING_API_KEY;
  });
});
