// Putting a date in a crew member's planned date box, and taking it back, for
// the Training Coordinator's saved sim visits and ground sessions.
const pool = require('../../db/pool');

// Runs fn(client) as one transaction.
async function inTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Returns whether this put the date there (false if it already was), so that
// removing the booking later leaves alone a date that was typed in first. A new
// date needs rostering again; the assigned examiner and any reason stay.
async function fillPlannedDate(client, crewMemberId, checkKey, date) {
  const { rowCount } = await client.query(
    `INSERT INTO crew_planned_checks (crew_member_id, check_key, planned_date, rostered)
     VALUES ($1, $2, $3, false)
     ON CONFLICT (crew_member_id, check_key) DO UPDATE SET planned_date = $3, rostered = false
     WHERE crew_planned_checks.planned_date IS DISTINCT FROM $3::date`,
    [crewMemberId, checkKey, date],
  );
  return rowCount > 0;
}

// Only if the box still holds that date. A row kept for its reason just loses
// the date, as when the box is cleared on the profile.
async function clearPlannedDate(client, crewMemberId, checkKey, date) {
  const box = [crewMemberId, checkKey, date];
  await client.query(
    'DELETE FROM crew_planned_checks WHERE crew_member_id = $1 AND check_key = $2 AND planned_date = $3 AND reason IS NULL',
    box,
  );
  await client.query(
    'UPDATE crew_planned_checks SET planned_date = NULL, rostered = false WHERE crew_member_id = $1 AND check_key = $2 AND planned_date = $3',
    box,
  );
}

// A real calendar day, e.g. not 31 February or a five-digit year.
function isRealDay(s) {
  const ms = Date.parse(`${s}T00:00:00Z`);
  return /^20\d\d-\d\d-\d\d$/.test(s) && !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}

module.exports = { inTransaction, fillPlannedDate, clearPlannedDate, isRealDay };
