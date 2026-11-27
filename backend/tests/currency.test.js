// When an item turns overdue: it is valid for the whole of its due date and
// becomes overdue at midnight Perth time (UTC+8) as that day ends.
import { describe, it, expect } from 'vitest';
import currency from '../src/lib/currency.js';

const { statusFor, competencyStatus, daysUntil } = currency;
// A date-only value as the database returns it.
const due = new Date('2026-12-08T00:00:00.000Z');
const perth = (text) => new Date(`${text}+08:00`);

describe('overdue at midnight', () => {
  for (const [label, status] of [['checks', statusFor], ['competencies', competencyStatus]]) {
    it(`${label}: valid all through the due date`, () => {
      expect(status(due, perth('2026-12-08T00:00:00'))).toBe('important');
      expect(status(due, perth('2026-12-08T07:59:00'))).toBe('important');
      expect(status(due, perth('2026-12-08T08:01:00'))).toBe('important');
      expect(status(due, perth('2026-12-08T23:59:59'))).toBe('important');
    });
    it(`${label}: overdue from midnight as the day ends`, () => {
      expect(status(due, perth('2026-12-09T00:00:00'))).toBe('overdue');
    });
  }

  it('keeps the warning bands on whole days', () => {
    const at = (day) => statusFor(due, perth(`${day}T12:00:00`));
    expect(at('2026-11-28')).toBe('important'); // 10 days out
    expect(at('2026-11-27')).toBe('due_soon'); // 11 days out
    expect(at('2026-11-08')).toBe('due_soon'); // 30 days out
    expect(at('2026-11-07')).toBe('approaching'); // 31 days out
    expect(at('2026-10-24')).toBe('approaching'); // 45 days out
    expect(at('2026-10-23')).toBe('ok'); // 46 days out
  });

  it('uses the Perth day of a real completion time', () => {
    // 7am Perth on 9 December is still 8 December in UTC.
    const moment = new Date('2026-12-08T23:00:00.000Z');
    expect(daysUntil(moment, perth('2026-12-09T20:00:00'))).toBe(0);
    expect(statusFor(moment, perth('2026-12-10T00:00:00'))).toBe('overdue');
  });

  it('still treats a missing date as before', () => {
    expect(statusFor(null)).toBe('overdue');
    expect(competencyStatus(null)).toBe('not_completed');
  });
});
