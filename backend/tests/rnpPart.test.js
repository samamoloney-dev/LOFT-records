// A Metro IPC is in two parts: the simulator part and an RNP part (second
// simulator or aircraft) within 28 days, by a possibly different examiner.
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../src/server.js';
import pool from '../db/pool.js';
import { createUser, loginAgent } from './helpers.js';

const require = createRequire(import.meta.url);
const { addDays, localDateString } = require('../src/lib/currency');
const inDays = (n) => localDateString(addDays(new Date(), n));

async function setUp() {
  const admin = await createUser({ email: 'hotc@test.local', role: 'HOTC', name: 'HOTC' });
  const mk = async (email, role, name, fleets = ['METRO_23']) => {
    const user = await createUser({ email, role, name, fleets });
    await pool.query(`UPDATE users SET check_access = ARRAY['PC','IPC']::check_access_type[] WHERE id = $1`, [user.id]);
    const agent = request.agent(app);
    await loginAgent(agent, email);
    return { user, agent };
  };
  const first = await mk('first@test.local', 'EXAMINER', 'First Examiner');
  const rnp = await mk('rnp@test.local', 'EXAMINER', 'Rnp Examiner');
  const other = await mk('other@test.local', 'EXAMINER', 'Other Examiner');
  const simOnly = await mk('sim@test.local', 'SIMULATOR_ONLY', 'Sim Only');
  const dash = await mk('dash@test.local', 'EXAMINER', 'Dash Examiner', ['DASH_8']);
  const adminAgent = request.agent(app);
  await loginAgent(adminAgent, 'hotc@test.local');
  const { rows: [crew] } = await pool.query(
    `INSERT INTO crew_members (first_name, last_name, type, role, fleets) VALUES ('Metro', 'Pilot', 'PILOT', 'CAPTAIN', ARRAY['METRO_23']::fleet[]) RETURNING id`,
  );
  const issue = async (date) => (await adminAgent.post('/api/checks').send({
    checkType: 'RECURRENT_SIMULATOR', appliesTo: 'PILOT', crewMemberId: crew.id, assignedTo: first.user.id,
    details: { variant: 'IPC_PC', actype: 'Metro', date, applicantName: 'Metro Pilot', examinerName: 'First Examiner' },
  })).body;
  return { adminAgent, first, rnp, other, simOnly, dash, crew, issue };
}

describe('two-part Metro IPC', () => {
  it('holds the check open after part 1, then the RNP examiner completes it', async () => {
    const { adminAgent, first, rnp, other, simOnly, dash, crew, issue } = await setUp();
    const check = await issue(inDays(-20));

    const part1 = await first.agent.patch(`/api/checks/${check.id}`).send({ result: 'PASS', completedAt: inDays(-20) });
    expect(part1.status).toBe(200);
    expect(part1.body.result).toBeNull();
    expect(part1.body.completedAt).toBeNull();
    expect(part1.body.details).toMatchObject({ part1Result: 'PASS', part1Date: inDays(-20) });

    // Part 1 is closed to its own examiner now, and cannot be re-marked.
    await first.agent.patch(`/api/checks/${check.id}`).send({ details: { examinerComments: 'changed' } });
    expect((await adminAgent.get(`/api/checks/${check.id}`)).body.details.examinerComments).toBeUndefined();
    expect((await first.agent.patch(`/api/checks/${check.id}`).send({ result: 'FAIL', completedAt: inDays(-20) })).status).toBe(409);

    // Assigning the RNP examiner: Metro and IPC ticked; not Simulator Only in the aircraft.
    const assign = (id, flownIn) => adminAgent.patch(`/api/checks/${check.id}`).send({ details: { rnp: { examinerId: id, flownIn } } });
    expect((await assign(dash.user.id, 'AIRCRAFT')).status).toBe(400);
    expect((await assign(simOnly.user.id, 'AIRCRAFT')).status).toBe(400);
    expect((await assign(simOnly.user.id, 'SIMULATOR')).status).toBe(200);
    const set = await assign(rnp.user.id, 'AIRCRAFT');
    expect(set.status).toBe(200);
    expect(set.body.details.rnp).toMatchObject({ examinerId: rnp.user.id, examinerName: 'Rnp Examiner', flownIn: 'AIRCRAFT' });

    // Only that examiner (and admins) can open it.
    expect((await rnp.agent.get(`/api/checks/${check.id}`)).status).toBe(200);
    expect((await other.agent.get(`/api/checks/${check.id}`)).status).toBe(403);
    expect((await other.agent.patch(`/api/checks/${check.id}`).send({ details: { rnp: { comments: 'x' } } })).status).toBe(403);
    expect((await rnp.agent.patch(`/api/checks/${check.id}`).send({ result: 'PASS' })).status).toBe(403);

    const save = (rnpFields) => rnp.agent.patch(`/api/checks/${check.id}`).send({ details: { examinerComments: 'not allowed', rnp: rnpFields } });
    expect((await save({ date: inDays(-1), groundComponent: 'PASS', enrouteCruise: 'PASS', comments: 'good' })).status).toBe(200);
    expect((await adminAgent.get(`/api/checks/${check.id}`)).body.details.examinerComments).toBeUndefined();

    // Needs both components passed to pass; the date has to fall inside 28 days.
    const failing = await save({ result: 'PASS', enrouteCruise: 'FAIL' });
    expect(failing.status).toBe(400);
    expect(failing.body.error).toMatch(/both components/);
    const late = await save({ result: 'PASS', enrouteCruise: 'PASS', date: inDays(10) });
    expect(late.status).toBe(400);

    const done = await save({ result: 'PASS', date: inDays(-1) });
    expect(done.status).toBe(200);
    expect(done.body.result).toBe('PASS');
    expect(localDateString(new Date(done.body.completedAt))).toBe(inDays(-1));
    expect(done.body.details.rnp).toMatchObject({ examinerSig: 'Rnp Examiner', applicantSig: 'Metro Pilot' });
    // Locked once complete.
    expect((await rnp.agent.patch(`/api/checks/${check.id}`).send({ details: { rnp: { comments: 'later' } } })).status).toBe(403);

    // The IPC counts from the RNP date; as a proficiency check from the first part.
    const member = (await adminAgent.get(`/api/crew/${crew.id}`)).body;
    expect(member.ipcPcRaw.lastIpc.slice(0, 10)).toBe(inDays(-1));
    expect(member.ipcPcRaw.lastIpcForPc.slice(0, 10)).toBe(inDays(-20));
  });

  it('fails the whole check when part 1 fails, and when the RNP part fails', async () => {
    const { first, rnp, adminAgent, issue } = await setUp();
    const a = await issue(inDays(-5));
    const failed = await first.agent.patch(`/api/checks/${a.id}`).send({ result: 'FAIL', completedAt: inDays(-5) });
    expect(failed.body.result).toBe('FAIL');

    const b = await issue(inDays(-6));
    await first.agent.patch(`/api/checks/${b.id}`).send({ result: 'PASS', completedAt: inDays(-6) });
    await adminAgent.patch(`/api/checks/${b.id}`).send({ details: { rnp: { examinerId: rnp.user.id, flownIn: 'SIMULATOR' } } });
    const res = await rnp.agent.patch(`/api/checks/${b.id}`).send({ details: { rnp: { date: inDays(-1), groundComponent: 'PASS', enrouteCruise: 'FAIL', result: 'FAIL' } } });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe('FAIL');
  });

  it('refuses an RNP part more than 28 days after part 1', async () => {
    const { first, rnp, adminAgent, issue } = await setUp();
    const c = await issue(inDays(-40));
    await first.agent.patch(`/api/checks/${c.id}`).send({ result: 'PASS', completedAt: inDays(-40) });
    await adminAgent.patch(`/api/checks/${c.id}`).send({ details: { rnp: { examinerId: rnp.user.id, flownIn: 'AIRCRAFT' } } });
    const res = await rnp.agent.patch(`/api/checks/${c.id}`).send({ details: { rnp: { date: inDays(-1), groundComponent: 'PASS', enrouteCruise: 'PASS', result: 'PASS' } } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/more than 28 days/);
  });

  it('leaves other forms as they were', async () => {
    const { first, adminAgent, crew } = await setUp();
    const dash = (await adminAgent.post('/api/checks').send({
      checkType: 'RECURRENT_SIMULATOR', appliesTo: 'PILOT', crewMemberId: crew.id, assignedTo: first.user.id,
      details: { variant: 'IPC_PC', actype: 'Dash 8', date: inDays(-2) },
    })).body;
    const res = await first.agent.patch(`/api/checks/${dash.id}`).send({ result: 'PASS', completedAt: inDays(-2) });
    expect(res.body.result).toBe('PASS');
  });
});
