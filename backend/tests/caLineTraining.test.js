import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import pool from '../db/pool.js';
import { createUser, createTrainee, loginAgent } from './helpers.js';

// Every test empties syllabus_items, so put the two paper discussion lists back
// exactly as the migration writes them.
const migration = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations', '0144_ca_line_training_record.sql'), 'utf8');
const seedDiscussion = () => pool.query(migration.slice(migration.indexOf('INSERT INTO syllabus_items')));

async function signedIn(role, email) {
  const user = await createUser({ name: `${role} Person`, email, role });
  const agent = request.agent(app);
  await loginAgent(agent, email);
  return { agent, user };
}

const caTrainee = (fleet = 'CA_DASH_8') => createTrainee({ firstName: 'Casey', type: 'CABIN_ATTENDANT', role: 'CABIN_ATTENDANT', fleet });

async function addFlight(agent, traineeId) {
  const res = await agent.post('/api/flights').send({ traineeId, date: '2026-05-01', hours: 0 });
  expect(res.status).toBe(201);
  return res.body;
}

async function complete(agent, flightId) {
  await agent.patch(`/api/flights/${flightId}`).send({ assessorSignature: 'A', candidateSignature: 'C' });
  expect((await agent.post(`/api/flights/${flightId}/finalize`)).status).toBe(200);
}

beforeEach(seedDiscussion);

describe('cabin attendant line training record', () => {
  it('holds both paper discussion lists in their own order', async () => {
    const { agent } = await signedIn('HOTC', 'hotc@test.local');
    const dash8 = (await agent.get(`/api/ca-training/trainee/${(await caTrainee()).id}`)).body;
    const fokker = (await agent.get(`/api/ca-training/trainee/${(await caTrainee('CA_FOKKER_100')).id}`)).body;
    expect(dash8.discussion).toHaveLength(57);
    expect(fokker.discussion).toHaveLength(42);
    expect(dash8.discussion[3].description).toBe('Discuss when and how to call Operations if unfit for duty including After Hours.');
    expect(fokker.discussion[0].required).toBe(false);
    expect([dash8.minFlights, dash8.headings.length, dash8.requiredFlights.length]).toEqual([10, 10, 6]);
    expect([fokker.minFlights, fokker.headings.length, fokker.requiredFlights.length]).toEqual([6, 9, 0]);
  });

  it('keeps a replaced line only on the record that ticked it', async () => {
    const { agent, user } = await signedIn('HOTC', 'hotc@test.local');
    const before = await caTrainee('CA_FOKKER_100');
    const after = await caTrainee('CA_FOKKER_100');
    const { rows } = await pool.query(
      `INSERT INTO syllabus_items (fleet, role_scope, phase, category, section, description)
       VALUES ('CA_FOKKER_100', 'BOTH', 1, 'Doors & Exits', 'DISCUSSION', 'Old wording') RETURNING id`,
    );
    await pool.query(
      `INSERT INTO syllabus_progress (trainee_id, syllabus_item_id, completed_at, signed_off_by, signed_off_by_name)
       VALUES ($1, $2, now(), $3, $4)`,
      [before.id, rows[0].id, user.id, user.name],
    );
    const retire = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations', '0145_retire_old_ca_training_items.sql'), 'utf8');
    await pool.query(retire.slice(retire.indexOf('UPDATE syllabus_items')));

    const kept = (await agent.get(`/api/ca-training/trainee/${before.id}`)).body.discussion;
    expect(kept).toHaveLength(43);
    expect(kept[42]).toMatchObject({ description: 'Old wording', result: 'SATISFACTORY' });
    expect((await agent.get(`/api/ca-training/trainee/${after.id}`)).body.discussion).toHaveLength(42);
    expect((await agent.get(`/api/syllabus/trainee/${after.id}`)).body).toHaveLength(42);
    expect((await agent.get('/api/syllabus/items')).body.some((i) => i.description === 'Old wording')).toBe(false);
  });

  it('lists ground school in the order of the paper record, not alphabetically', async () => {
    const earlier = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations', '0091_ca_ground_school.sql'), 'utf8');
    await pool.query(earlier.slice(earlier.indexOf('DO $$')));
    const update = migration.slice(migration.indexOf('UPDATE ground_school_items'));
    await pool.query(update.slice(0, update.indexOf(';') + 1));
    const { agent } = await signedIn('HOTC', 'hotc@test.local');
    const items = (await agent.get(`/api/ground-school/trainee/${(await caTrainee()).id}`)).body;
    expect(items).toHaveLength(20);
    expect([items[0].description, items[13].description, items[14].description, items[19].description]).toEqual([
      'SMS Training', 'English Language Proficiency', 'Crew Incapacitation Training', 'Cabin Normal and Emergency Procedures Training',
    ]);
    expect(items[0].category).toBe('CASR 121 Initial Training');
  });

  it('gives each flight the next sheet and keeps one tick and comment per heading', async () => {
    const { agent } = await signedIn('CA_TRAINER', 'trainer@test.local');
    const trainee = await caTrainee();
    const flights = [];
    for (let i = 0; i < 11; i += 1) {
      const flight = await addFlight(agent, trainee.id);
      flights.push(flight);
      await complete(agent, flight.id);
    }
    expect(flights.map((f) => f.caSheet.loftNo)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(flights.map((f) => f.sectorDetails.aircraft.slice(-3))).toEqual(['300', '300', '300', '300', '300', '300', '300', '300', '100', '100', '300']);

    // Two 8-100 flights complete that required item on their own.
    const record = (await agent.get(`/api/ca-training/trainee/${trainee.id}`)).body;
    expect(record.requiredFlights.find((r) => r.key === 'DASH100_X2').done).toBe(true);

    const open = await addFlight(agent, trainee.id);
    const url = `/api/ca-training/flight/${open.id}`;
    await agent.put(url).send({ ticks: { signingOn: true, descent: true }, comments: { descent: 'Good' } });
    const sheet = (await agent.put(url).send({ ticks: { descent: false }, required: { NON_APU: true } })).body.caSheet;
    expect(sheet.ticks).toEqual({ signingOn: true });
    expect(sheet.comments).toEqual({ descent: 'Good' });
    const after = (await agent.get(`/api/ca-training/trainee/${trainee.id}`)).body;
    expect(after.headings.find((h) => h.key === 'signingOn').flights).toBe(1);
    const nonApu = after.requiredFlights.find((r) => r.key === 'NON_APU');
    expect(nonApu.done).toBe(true);
    expect(nonApu.entries[0].byName).toBe('CA_TRAINER Person');

    expect((await agent.put(url).send({ ticks: { landingGround: true } })).status).toBe(400);
    await complete(agent, open.id);
    expect((await agent.put(url).send({ ticks: { landing: true } })).status).toBe(409);
  });

  it('keeps someone else’s flight and the trainer choice to those allowed', async () => {
    const trainer = await signedIn('CA_TRAINER', 'trainer@test.local');
    const other = await signedIn('CA_TRAINER', 'other@test.local');
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const trainee = await caTrainee();
    const flight = await addFlight(trainer.agent, trainee.id);
    const url = `/api/ca-training/flight/${flight.id}`;
    expect((await other.agent.put(url).send({ ticks: { landing: true } })).status).toBe(403);
    expect((await trainer.agent.put(url).send({ trainerId: other.user.id })).status).toBe(403);
    const moved = await hotc.agent.put(url).send({ trainerId: other.user.id });
    expect(moved.body.trainingCaptainId).toBe(other.user.id);
  });

  it('records the discussion list with a result, initials and comment', async () => {
    const { agent } = await signedIn('CA_TRAINER', 'trainer@test.local');
    const trainee = await caTrainee('CA_FOKKER_100');
    const [first, second] = (await agent.get(`/api/ca-training/trainee/${trainee.id}`)).body.discussion;
    const url = (item) => `/api/ca-training/trainee/${trainee.id}/discussion/${item.id}`;
    const line = async (res) => res.body.discussion.find((d) => d.id === first.id);

    let saved = await line(await agent.put(url(first)).send({ result: 'NA' }));
    expect([saved.result, saved.signedOffByName]).toEqual(['NA', 'CA_TRAINER Person']);
    saved = await line(await agent.put(url(first)).send({ comment: 'Seen on the ground' }));
    expect([saved.result, saved.comment]).toEqual(['NA', 'Seen on the ground']);
    saved = await line(await agent.put(url(first)).send({ result: null }));
    expect([saved.result, saved.completedAt, saved.comment]).toEqual([null, null, 'Seen on the ground']);

    const note = await agent.put(url(second)).send({ comment: 'Not yet' });
    expect(note.body.discussion[1].completedAt).toBeNull();
  });

  it('records required flights by hand and only on the Dash 8', async () => {
    const { agent } = await signedIn('CA_TRAINER', 'trainer@test.local');
    const dash8 = await caTrainee();
    const added = await agent.post(`/api/ca-training/trainee/${dash8.id}/required-flights`).send({ key: 'REFUEL_PAX', date: '2026-04-02' });
    expect(added.status).toBe(201);
    const entry = added.body.requiredFlights.find((r) => r.key === 'REFUEL_PAX').entries[0];
    const removed = await agent.delete(`/api/ca-training/trainee/${dash8.id}/required-flights/${entry.id}`);
    expect(removed.body.requiredFlights.find((r) => r.key === 'REFUEL_PAX').done).toBe(false);
    const fokker = await caTrainee('CA_FOKKER_100');
    expect((await agent.post(`/api/ca-training/trainee/${fokker.id}/required-flights`).send({ key: 'REFUEL_PAX', date: '2026-04-02' })).status).toBe(400);
  });

  it('holds Check to Line until the record is complete, unless HOTC or HOFO override it', async () => {
    const checker = await signedIn('CA_CHECKER', 'checker@test.local');
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const trainee = await caTrainee('CA_FOKKER_100');
    const url = `/api/ctl/${trainee.id}`;

    const before = (await checker.agent.get(url)).body;
    expect(before.missing).toHaveLength(3);
    expect((await checker.agent.put(url).send({ overallResult: 'PASS' })).status).toBe(409);
    expect((await checker.agent.put(url).send({ overallResult: 'FAIL' })).status).toBe(200);
    expect((await checker.agent.post(`${url}/complete`)).status).toBe(409);
    expect((await checker.agent.post(`${url}/override`).send({ reason: 'x' })).status).toBe(403);
    expect((await hotc.agent.post(`${url}/override`).send({ reason: '  ' })).status).toBe(400);

    const overridden = await hotc.agent.post(`${url}/override`).send({ reason: 'Flown on paper' });
    expect(overridden.body.overrideByName).toBe('HOTC Person');
    expect((await checker.agent.put(url).send({ overallResult: 'PASS' })).status).toBe(200);
    expect((await checker.agent.post(`${url}/complete`)).status).toBe(200);
  });

  it('allows Check to Line once flights, headings and discussion are all done', async () => {
    const { agent } = await signedIn('HOTC', 'hotc@test.local');
    const trainee = await caTrainee('CA_FOKKER_100');
    const record = (await agent.get(`/api/ca-training/trainee/${trainee.id}`)).body;
    for (let i = 0; i < 6; i += 1) {
      const flight = await addFlight(agent, trainee.id);
      await agent.put(`/api/ca-training/flight/${flight.id}`).send({ ticks: Object.fromEntries(record.headings.map((h) => [h.key, true])) });
      await complete(agent, flight.id);
    }
    for (const item of record.discussion.filter((d) => d.required)) {
      await agent.put(`/api/ca-training/trainee/${trainee.id}/discussion/${item.id}`).send({ result: 'SATISFACTORY' });
    }
    expect((await agent.get(`/api/ctl/${trainee.id}`)).body.missing).toEqual([]);
    expect((await agent.put(`/api/ctl/${trainee.id}`).send({ overallResult: 'PASS' })).status).toBe(200);
  });
});

describe('cabin attendant trainer and the Check to Line checklist', () => {
  const RECOMMEND = 'Satisfactorily completed all items of the training record and discussion list; recommended for a Check to Line';

  it('lets a CA Trainer fill it in and recommend, leaving the result to the checker', async () => {
    const trainer = await signedIn('CA_TRAINER', 'trainer@test.local');
    const hotc = await signedIn('HOTC', 'hotc@test.local');
    const checker = await signedIn('CA_CHECKER', 'checker@test.local');
    const trainee = await caTrainee('CA_FOKKER_100');
    const url = `/api/ctl/${trainee.id}`;

    // Assigned to the checker already: the trainer still prepares it.
    await hotc.agent.put(url).send({ assignedTo: checker.user.id });
    // The record isn't complete, so the recommendation is held as for anyone.
    expect((await trainer.agent.put(url).send({ assessmentItems: { [RECOMMEND]: true } })).status).toBe(409);
    await hotc.agent.post(`${url}/override`).send({ reason: 'Flown on paper' });

    const saved = await trainer.agent.put(url).send({ assessmentItems: { [RECOMMEND]: true }, comments: 'Ready', assessorSignature: 'Trainer' });
    expect(saved.status).toBe(200);
    expect(saved.body.assessmentItems[RECOMMEND]).toBe(true);
    expect((await trainer.agent.put(url).send({ overallResult: 'PASS' })).status).toBe(403);
    expect((await trainer.agent.put(url).send({ assignedTo: null })).status).toBe(403);
    expect((await trainer.agent.post(`${url}/complete`)).status).toBe(403);

    expect((await checker.agent.put(url).send({ overallResult: 'PASS' })).status).toBe(200);
    expect((await trainer.agent.put(url).send({ comments: 'Late change' })).status).toBe(409);
  });
});

describe('pilot line check form revision', () => {
  it('keeps the revision a check was done on', async () => {
    await pool.query(
      `INSERT INTO form_reference_docs (form_key, doc_ref, revision) VALUES ('PILOT_LINE_CHECK', 'DOC', '26/02')
       ON CONFLICT (form_key) DO UPDATE SET revision = '26/02'`,
    );
    const add = async (date) => (await pool.query(
      `INSERT INTO checks (check_type, applies_to, completed_at, result) VALUES ('PILOT_LINE_CHECK', 'PILOT', $1, 'PASS') RETURNING id, form_revision`,
      [date],
    )).rows[0];
    const old = await add('2026-12-10');
    const current = await add('2026-12-16');
    expect([old.form_revision, current.form_revision]).toEqual(['26/01', '26/02']);

    // A later revision changes neither.
    await pool.query("UPDATE form_reference_docs SET revision = '27/01' WHERE form_key = 'PILOT_LINE_CHECK'");
    await pool.query("UPDATE checks SET details = '{}'::jsonb");
    const { rows } = await pool.query('SELECT form_revision FROM checks ORDER BY completed_at');
    expect(rows.map((r) => r.form_revision)).toEqual(['26/01', '26/02']);
  });
});
