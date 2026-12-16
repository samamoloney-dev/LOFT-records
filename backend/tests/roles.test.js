import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import pool from '../db/pool.js';
import { createUser, createTrainee, loginAgent } from './helpers.js';

describe('role rules (docs/project-brief.md Section 4)', () => {
  it('lets a Training Captain create and edit only their own flight, not another TC\'s', async () => {
    const tc1 = await createUser({ email: 'tc1@test.local', role: 'TRAINING_CAPTAIN' });
    await createUser({ email: 'tc2@test.local', role: 'TRAINING_CAPTAIN' });
    const trainee = await createTrainee({});

    const tc1Agent = request.agent(app);
    await loginAgent(tc1Agent, 'tc1@test.local');
    const created = await tc1Agent.post('/api/flights').send({ traineeId: trainee.id, date: '2026-01-01', hours: 1 });
    expect(created.status).toBe(201);
    expect(created.body.trainingCaptainId).toBe(tc1.id);

    const tc2Agent = request.agent(app);
    await loginAgent(tc2Agent, 'tc2@test.local');
    const forbiddenEdit = await tc2Agent.patch(`/api/flights/${created.body.id}`).send({ debriefComments: 'hijacked' });
    expect(forbiddenEdit.status).toBe(403);
  });

  // Admins keep an override on purpose: otherwise a flight left open by someone
  // no longer around would block that trainee's next flight for good.
  it('lets an admin override the Training Captain lock on a flight', async () => {
    await createUser({ email: 'tc3@test.local', role: 'TRAINING_CAPTAIN' });
    await createUser({ email: 'hotc3@test.local', role: 'HOTC' });
    const trainee = await createTrainee({});

    const tcAgent = request.agent(app);
    await loginAgent(tcAgent, 'tc3@test.local');
    const created = await tcAgent.post('/api/flights').send({ traineeId: trainee.id, date: '2026-01-01', hours: 1 });

    const hotcAgent = request.agent(app);
    await loginAgent(hotcAgent, 'hotc3@test.local');
    const res = await hotcAgent.patch(`/api/flights/${created.body.id}`).send({ debriefComments: 'admin correction' });
    expect(res.status).toBe(200);
    expect(res.body.debriefComments).toBe('admin correction');
  });

  it('does not erase other flight fields when only the rating is updated', async () => {
    await createUser({ email: 'tc4@test.local', role: 'TRAINING_CAPTAIN' });
    const trainee = await createTrainee({});

    const tcAgent = request.agent(app);
    await loginAgent(tcAgent, 'tc4@test.local');
    const created = await tcAgent.post('/api/flights').send({ traineeId: trainee.id, date: '2026-01-01', hours: 3 });
    await tcAgent.patch(`/api/flights/${created.body.id}`).send({ debriefComments: 'good sector work' });

    const ratingUpdate = await tcAgent.patch(`/api/flights/${created.body.id}`).send({ loftPerformanceRating: 'Above average' });
    expect(ratingUpdate.status).toBe(200);
    expect(ratingUpdate.body.debriefComments).toBe('good sector work');
    expect(Number(ratingUpdate.body.hours)).toBe(3);

    const nextSortieUpdate = await tcAgent.patch(`/api/flights/${created.body.id}`).send({ nextSortieNotes: 'Focus on crosswind landings' });
    expect(nextSortieUpdate.status).toBe(200);
    expect(nextSortieUpdate.body.debriefComments).toBe('good sector work');
    expect(nextSortieUpdate.body.nextSortieNotes).toBe('Focus on crosswind landings');
  });

  it('lets a trainee acknowledge only their own finalized flight, without erasing data', async () => {
    await createUser({ email: 'tc5@test.local', role: 'TRAINING_CAPTAIN' });
    const traineeUser = await createUser({ email: 'trainee1@test.local', role: 'TRAINEE' });
    const trainee = await createTrainee({});
    await pool.query('UPDATE trainees SET user_id = $1 WHERE id = $2', [traineeUser.id, trainee.id]);

    const tcAgent = request.agent(app);
    await loginAgent(tcAgent, 'tc5@test.local');
    const created = await tcAgent.post('/api/flights').send({ traineeId: trainee.id, date: '2026-01-01', hours: 2 });

    const traineeAgent = request.agent(app);
    await loginAgent(traineeAgent, 'trainee1@test.local');

    const beforeFinalize = await traineeAgent.post(`/api/flights/${created.body.id}/acknowledge`);
    expect(beforeFinalize.status).toBe(409);

    const unsigned = await tcAgent.post(`/api/flights/${created.body.id}/finalize`);
    expect(unsigned.status).toBe(409);
    expect(unsigned.body.error).toMatch(/assessor and candidate must sign/);
    await tcAgent.patch(`/api/flights/${created.body.id}`).send({ assessorSignature: 'TC Five', candidateSignature: 'Trainee One' });
    expect((await tcAgent.post(`/api/flights/${created.body.id}/finalize`)).status).toBe(200);
    const ack = await traineeAgent.post(`/api/flights/${created.body.id}/acknowledge`);
    expect(ack.status).toBe(200);
    expect(ack.body.acknowledgedByTrainee).toBe(true);
    expect(Number(ack.body.hours)).toBe(2);
  });

  it('blocks a CA Trainer from viewing pilot trainee records', async () => {
    await createUser({ email: 'ca.trainer@test.local', role: 'CA_TRAINER' });
    const pilot = await createTrainee({ type: 'PILOT', role: 'FIRST_OFFICER', fleet: 'DASH_8' });

    const agent = request.agent(app);
    await loginAgent(agent, 'ca.trainer@test.local');
    const res = await agent.get(`/api/trainees/${pilot.id}`);
    expect(res.status).toBe(403);
  });

  it('lets HOTC, Examiner, CA Trainer, and CA Checker create flights, not just Training Captain', async () => {
    const roles = ['HOTC', 'EXAMINER', 'CA_TRAINER', 'CA_CHECKER'];
    for (const role of roles) {
      await createUser({ email: `${role.toLowerCase()}.creator@test.local`, role });
    }
    const pilot = await createTrainee({ type: 'PILOT', role: 'FIRST_OFFICER', fleet: 'DASH_8' });
    const cabinAttendant = await createTrainee({ type: 'CABIN_ATTENDANT', role: 'CABIN_ATTENDANT', fleet: 'CA_DASH_8' });

    for (const role of ['HOTC', 'EXAMINER']) {
      const agent = request.agent(app);
      await loginAgent(agent, `${role.toLowerCase()}.creator@test.local`);
      const res = await agent.post('/api/flights').send({ traineeId: pilot.id, date: '2026-01-01', hours: 1 });
      expect(res.status).toBe(201);
    }
    // Cabin attendant flights are one at a time: the open one has to be
    // completed before anyone can add the next.
    const caTrainer = request.agent(app);
    await loginAgent(caTrainer, 'ca_trainer.creator@test.local');
    const caChecker = request.agent(app);
    await loginAgent(caChecker, 'ca_checker.creator@test.local');
    const flight = { traineeId: cabinAttendant.id, date: '2026-01-01', hours: 1 };

    const first = await caTrainer.post('/api/flights').send(flight);
    expect(first.status).toBe(201);
    expect((await caChecker.post('/api/flights').send(flight)).status).toBe(409);
    await caTrainer.patch(`/api/flights/${first.body.id}`).send({ assessorSignature: 'CA Trainer', candidateSignature: 'Cabin Attendant' });
    expect((await caTrainer.post(`/api/flights/${first.body.id}/finalize`)).status).toBe(200);
    expect((await caChecker.post('/api/flights').send(flight)).status).toBe(201);
  });

  it('lets a Check Captain create flights, but not a trainee or a Ground Instructor', async () => {
    await createUser({ email: 'trainee.creator@test.local', role: 'TRAINEE' });
    await createUser({ email: 'gi.creator@test.local', role: 'GROUND_INSTRUCTOR' });
    await createUser({ email: 'cc.creator@test.local', role: 'CC' });
    const trainee = await createTrainee({});

    const expected = { 'trainee.creator@test.local': 403, 'gi.creator@test.local': 403, 'cc.creator@test.local': 201 };
    for (const [email, status] of Object.entries(expected)) {
      const agent = request.agent(app);
      await loginAgent(agent, email);
      const res = await agent.post('/api/flights').send({ traineeId: trainee.id, date: '2026-01-01', hours: 1 });
      expect(res.status, email).toBe(status);
    }
  });

  it('locks a flight to its creator against any other non-admin, whatever their role', async () => {
    await createUser({ email: 'hotc.owner@test.local', role: 'HOTC' });
    await createUser({ email: 'examiner.other@test.local', role: 'EXAMINER' });
    const trainee = await createTrainee({});

    const ownerAgent = request.agent(app);
    await loginAgent(ownerAgent, 'hotc.owner@test.local');
    const created = await ownerAgent.post('/api/flights').send({ traineeId: trainee.id, date: '2026-01-01', hours: 1 });
    expect(created.status).toBe(201);

    const otherAgent = request.agent(app);
    await loginAgent(otherAgent, 'examiner.other@test.local');
    const res = await otherAgent.patch(`/api/flights/${created.body.id}`).send({ debriefComments: 'not mine to edit' });
    expect(res.status).toBe(403);
  });

  it('hides archived trainees from everyone except HOTC/HOFO/Flight Ops Admin', async () => {
    await createUser({ email: 'examiner1@test.local', role: 'EXAMINER' });
    await createUser({ email: 'hofo1@test.local', role: 'HOFO' });
    const archived = await createTrainee({});
    await pool.query('UPDATE trainees SET archived = true, archived_at = now() WHERE id = $1', [archived.id]);

    const examinerAgent = request.agent(app);
    await loginAgent(examinerAgent, 'examiner1@test.local');
    const denied = await examinerAgent.get(`/api/trainees/${archived.id}`);
    expect(denied.status).toBe(403);

    const hofoAgent = request.agent(app);
    await loginAgent(hofoAgent, 'hofo1@test.local');
    const allowed = await hofoAgent.get(`/api/trainees/${archived.id}`);
    expect(allowed.status).toBe(200);
  });

  it('lets HOTC manage syllabus curriculum items, and a new item shows up for a matching trainee', async () => {
    await createUser({ email: 'hotc.syllabus@test.local', role: 'HOTC' });
    await createUser({ email: 'tc.syllabus@test.local', role: 'TRAINING_CAPTAIN' });
    const trainee = await createTrainee({ type: 'CABIN_ATTENDANT', role: 'CABIN_ATTENDANT', fleet: 'CA_DASH_8', phase: 1 });

    const hotcAgent = request.agent(app);
    await loginAgent(hotcAgent, 'hotc.syllabus@test.local');

    const forbidden = request.agent(app);
    await loginAgent(forbidden, 'tc.syllabus@test.local');
    const tcAttempt = await forbidden.post('/api/syllabus/items').send({
      fleet: 'CA_DASH_8', roleScope: 'BOTH', phase: 1, category: 'Emergency', description: 'Should not be allowed',
    });
    expect(tcAttempt.status).toBe(403);

    const created = await hotcAgent.post('/api/syllabus/items').send({
      fleet: 'CA_DASH_8', roleScope: 'BOTH', phase: 1, category: 'Emergency', description: 'Cabin emergency drill',
    });
    expect(created.status).toBe(201);

    const forTrainee = await hotcAgent.get(`/api/syllabus/trainee/${trainee.id}`);
    expect(forTrainee.body.some((item) => item.description === 'Cabin emergency drill')).toBe(true);

    const deleted = await hotcAgent.delete(`/api/syllabus/items/${created.body.id}`);
    expect(deleted.status).toBe(204);
  });

  it('records who signed off a syllabus item: the chosen trainer, otherwise whoever is signed in', async () => {
    await createUser({ name: 'Signed In Trainer', email: 'tc.signoff@test.local', role: 'TRAINING_CAPTAIN' });
    const other = await createUser({ name: 'TC Jones', email: 'tc.jones@test.local', role: 'TRAINING_CAPTAIN' });
    const trainee = await createTrainee({});
    const syllabusItem = await pool.query(
      `INSERT INTO syllabus_items (fleet, role_scope, phase, category, section, description, required)
       VALUES ('DASH_8', 'BOTH', 1, 'General', 'SYLLABUS', 'Test item', true) RETURNING *`,
    );

    const agent = request.agent(app);
    await loginAgent(agent, 'tc.signoff@test.local');

    const byDefault = await agent.post(`/api/syllabus/trainee/${trainee.id}/complete`).send({
      syllabusItemId: syllabusItem.rows[0].id,
      // A typed name is never trusted - the name comes from the staff record.
      signedOffByName: 'Somebody Else',
    });
    expect(byDefault.status).toBe(200);
    expect(byDefault.body.signedOffByName).toBe('Signed In Trainer');

    const unknown = await agent.post(`/api/syllabus/trainee/${trainee.id}/complete`).send({
      syllabusItemId: syllabusItem.rows[0].id,
      signedOffBy: '00000000-0000-0000-0000-000000000000',
    });
    expect(unknown.status).toBe(400);

    const signedOff = await agent.post(`/api/syllabus/trainee/${trainee.id}/complete`).send({
      syllabusItemId: syllabusItem.rows[0].id,
      signedOffBy: other.id,
    });
    expect(signedOff.status).toBe(200);
    expect(signedOff.body.signedOffByName).toBe('TC Jones');

    const forTrainee = await agent.get(`/api/syllabus/trainee/${trainee.id}`);
    const found = forTrainee.body.find((i) => i.id === syllabusItem.rows[0].id);
    expect(found.signedOffByName).toBe('TC Jones');
    expect(found.completedAt).not.toBeNull();
  });

  it('advances a trainee to the next phase only once both signatures are present', async () => {
    await createUser({ email: 'tc.phase@test.local', role: 'TRAINING_CAPTAIN' });
    const traineeUser = await createUser({ email: 'trainee.phase@test.local', role: 'TRAINEE' });
    const trainee = await createTrainee({ phase: 1 });
    await pool.query('UPDATE trainees SET user_id = $1 WHERE id = $2', [traineeUser.id, trainee.id]);

    const tcAgent = request.agent(app);
    await loginAgent(tcAgent, 'tc.phase@test.local');
    const traineeAgent = request.agent(app);
    await loginAgent(traineeAgent, 'trainee.phase@test.local');

    const tooSoon = await tcAgent.post(`/api/syllabus/trainee/${trainee.id}/phase-completions/1/complete`);
    expect(tooSoon.status).toBe(400);

    const tcSign = await tcAgent.put(`/api/syllabus/trainee/${trainee.id}/phase-completions/1`).send({ trainingCaptainSignature: 'TC Jones' });
    expect(tcSign.status).toBe(200);

    // A trainee may only sign their own applicant signature, not the TC's.
    const forbidden = await traineeAgent.put(`/api/syllabus/trainee/${trainee.id}/phase-completions/1`).send({ trainingCaptainSignature: 'hijacked' });
    expect(forbidden.status).toBe(403);

    const applicantSign = await traineeAgent.put(`/api/syllabus/trainee/${trainee.id}/phase-completions/1`).send({ applicantSignature: 'J. Carter' });
    expect(applicantSign.status).toBe(200);

    const completed = await tcAgent.post(`/api/syllabus/trainee/${trainee.id}/phase-completions/1/complete`);
    expect(completed.status).toBe(200);
    expect(completed.body.completedAt).not.toBeNull();

    const updatedTrainee = await tcAgent.get(`/api/trainees/${trainee.id}`);
    expect(updatedTrainee.body.phase).toBe(2);
  });
});
