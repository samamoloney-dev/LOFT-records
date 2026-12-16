// New hires stay out of Needs Attention until ground school is signed off.
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';

const require = createRequire(import.meta.url);
const { needsAttentionFor } = require('../src/lib/newStarter');

const course = { label: 'CPR Refresher' };
const check = { label: 'Line Check', rostered: false };
const member = (type, items) => ({ id: 'c1', type, allItems: items });
const blank = member('CABIN_ATTENDANT', [course, check]);
const established = member('CABIN_ATTENDANT', [{ ...course, dueDate: '2027-01-01' }, check]);
const none = new Set();

describe('new hires in Needs Attention', () => {
  it('leaves out a LOFT trainee until ground school is signed, then shows their courses only', () => {
    const who = { isTrainee: true, traineeId: 't1', signed: none };
    expect(needsAttentionFor(course, blank, who)).toBe(false);
    const signed = { ...who, signed: new Set(['trainee:t1:GROUND_SCHOOL']) };
    expect(needsAttentionFor(course, blank, signed)).toBe(true);
    expect(needsAttentionFor(check, blank, signed)).toBe(false);
  });

  it('uses the aircraft conversion sign-off for pilots', () => {
    const pilot = member('PILOT', [course]);
    const who = { isTrainee: true, traineeId: 't2', signed: new Set(['trainee:t2:AIRCRAFT_CONVERSION']) };
    expect(needsAttentionFor(course, pilot, who)).toBe(true);
    expect(needsAttentionFor(course, pilot, { ...who, signed: new Set(['trainee:t2:GROUND_SCHOOL']) })).toBe(false);
  });

  it('treats a profile with nothing on record as a new hire, and nobody else', () => {
    const who = { isTrainee: false, traineeId: null, signed: none };
    expect(needsAttentionFor(course, blank, who)).toBe(false);
    expect(needsAttentionFor(check, established, who)).toBe(true);
    expect(needsAttentionFor(check, blank, { ...who, signed: new Set(['crew:c1:GROUND_SCHOOL']) })).toBe(true);
  });
});
