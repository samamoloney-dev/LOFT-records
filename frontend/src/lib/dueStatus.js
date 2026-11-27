// Classifies a plain due date (no grace window, unlike the backend's
// check-currency rules) against today - used for competencies, which just
// have a straight due date rather than a computed recurrency rule. Mirrors
// backend/src/lib/currency.js's competencyStatus - same graduated bands
// (important 0-10 days, due_soon 11-30, approaching 31-45 out).
import { daysUntilDue } from './localDate';

export function competencyStatus(dueDate) {
  if (!dueDate) return 'not_completed'; // never completed - distinct from a lapsed renewal
  // Valid for the whole of the due date; overdue from midnight as it ends.
  const days = daysUntilDue(dueDate);
  if (days < 0) return 'overdue';
  if (days <= 10) return 'important';
  if (days <= 30) return 'due_soon';
  if (days <= 45) return 'approaching';
  return 'ok';
}
