// Course dates that follow a check form: Refresher Training moves with the
// pilot's line check, and FS Pilot Recurrent Training is renewed by its own
// form (offered when a PC or IPC is issued).
const pool = require('../../db/pool');
const { localDateString } = require('./currency');
const { logAction } = require('./audit');
const { REFRESHER, addPeriod, planCourse } = require('./coursePeriods');

// Both wordings the course has gone by.
const FS_RECURRENT_NAMES = ['fs pilot recurrent training', 'flight standards pilot recurrent training'];

// Proficiency checks are about this far apart when none is booked yet.
const MONTHS_TO_NEXT_SESSION = 6;
// A planned date this close to the session being issued is that session.
const SAME_SESSION_DAYS = 14;

// Called when a pilot line check is passed. If Refresher was done for this one,
// it takes the new line check date; otherwise its date stays where it is.
async function moveRefresherWithLineCheck(check, actingUser) {
  const flown = localDateString(new Date(check.completedAt));
  const { rows } = await pool.query(
    `SELECT cc.id, to_char(cc.completed_date, 'YYYY-MM-DD') AS completed,
            to_char(cm.line_check_anchor_date, 'YYYY-MM-DD') AS anchor
     FROM crew_competencies cc
     JOIN competency_types ct ON ct.id = cc.competency_type_id
     JOIN crew_members cm ON cm.id = cc.crew_member_id
     WHERE cc.crew_member_id = $1 AND ct.name = $2 AND cm.type = 'PILOT'`,
    [check.crewMemberId, REFRESHER],
  );
  const refresher = rows[0];
  if (!refresher?.completed) return;

  // "Done for this one": after the previous line check, and within the year.
  const { rows: earlier } = await pool.query(
    `SELECT completed_at FROM checks
     WHERE crew_member_id = $1 AND check_type = 'PILOT_LINE_CHECK' AND completed_at IS NOT NULL AND id != $2
     ORDER BY completed_at DESC`,
    [check.crewMemberId, check.id],
  );
  const previous = earlier.map((r) => localDateString(r.completed_at)).find((d) => d < flown);
  const done = refresher.completed;
  if (done > flown || done < addPeriod(flown, { number: -1, unit: 'YEARS' }) || (previous && done <= previous)) return;

  // Required here rather than at the top: crew.js itself loads checks.js.
  const { lineCheckDueDay } = require('../routes/crew');
  const due = await lineCheckDueDay(check.crewMemberId, refresher.anchor);
  if (!due) return;
  await pool.query(
    `UPDATE crew_competencies SET due_date = $1, calculated_due_date = NULL, due_override_reason = NULL,
       planned_date = NULL, reason = NULL WHERE id = $2`,
    [due, refresher.id],
  );
  await logAction({
    userId: actingUser.id, action: 'UPDATE', targetTable: 'crew_competencies', targetId: refresher.id,
    description: `Refresher Training for ${check.crewMemberName} now due ${due}, with the line check completed ${flown}`,
  });
}

// Refresher Training has to be completed before a line check is booked. It
// counts as done for the coming line check when it was completed after the
// previous one (or, with none yet, at all). Returns the message to show when it
// has not been, or null when it is done or does not apply to this pilot.
async function refresherBlocksLineCheck(crewMemberId) {
  const { rows } = await pool.query(
    `SELECT cm.type, cm.fleets, to_char(cm.line_check_anchor_date, 'YYYY-MM-DD') AS anchor,
            ct.id AS type_id, ct.applies_to, ct.fleets AS type_fleets, ct.staff_roles,
            COALESCE(cc.na, false) AS na, to_char(cc.completed_date, 'YYYY-MM-DD') AS completed
     FROM crew_members cm
     LEFT JOIN competency_types ct ON ct.name = $2 AND ct.archived = false
     LEFT JOIN crew_competencies cc ON cc.competency_type_id = ct.id AND cc.crew_member_id = cm.id
     WHERE cm.id = $1
     ORDER BY ct.syllabus_id NULLS FIRST LIMIT 1`,
    [crewMemberId, REFRESHER],
  );
  const r = rows[0];
  if (!r || r.type !== 'PILOT' || !r.type_id || r.na) return null;
  if (r.applies_to && r.applies_to !== 'PILOT') return null;
  if (r.staff_roles && r.staff_roles.length) return null;
  const fleets = Array.isArray(r.fleets) ? r.fleets : String(r.fleets || '').replace(/[{}]/g, '').split(',').filter(Boolean);
  const typeFleets = Array.isArray(r.type_fleets) ? r.type_fleets : String(r.type_fleets || '').replace(/[{}]/g, '').split(',').filter(Boolean);
  if (typeFleets.length && !typeFleets.some((f) => fleets.includes(f))) return null;

  const { rows: last } = await pool.query(
    `SELECT completed_at FROM checks
     WHERE crew_member_id = $1 AND check_type = 'PILOT_LINE_CHECK' AND completed_at IS NOT NULL AND result = 'PASS' AND archived = false
     ORDER BY completed_at DESC LIMIT 1`,
    [crewMemberId],
  );
  const previous = last[0] ? localDateString(new Date(last[0].completed_at)) : r.anchor;
  if (r.completed && (!previous || r.completed > previous)) return null;
  return 'Refresher Training must be completed before a line check can be booked';
}

async function fsRecurrentType() {
  const { rows } = await pool.query(
    `SELECT * FROM competency_types WHERE lower(btrim(name)) = ANY($1) AND archived = false
     ORDER BY syllabus_id NULLS FIRST LIMIT 1`,
    [FS_RECURRENT_NAMES],
  );
  return rows[0] || null;
}

// The expiry its form will set for a completion on `completed`, or null.
async function fsRecurrentDue(completed) {
  const type = await fsRecurrentType();
  return type ? planCourse(type, {}, completed)?.due || null : null;
}

// Its form completed: record the date and the expiry that follows from it. An
// older form filled in late leaves a newer completion alone.
async function recordFsRecurrent(check) {
  const type = await fsRecurrentType();
  if (!type) return;
  const completed = localDateString(new Date(check.completedAt));
  const due = planCourse(type, {}, completed)?.due || null;
  await pool.query(
    `INSERT INTO crew_competencies (crew_member_id, competency_type_id, completed_date, due_date)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (crew_member_id, competency_type_id) DO UPDATE SET
       completed_date = $3, due_date = COALESCE($4, crew_competencies.due_date),
       calculated_due_date = NULL, due_override_reason = NULL, planned_date = NULL, reason = NULL
     WHERE crew_competencies.completed_date IS NULL OR crew_competencies.completed_date <= $3`,
    [check.crewMemberId, type.id, completed, due],
  );
}

// Whether to offer the recurrent form with a PC or IPC on `session`: only at
// the last proficiency check before it expires.
async function fsRecurrentOffer(crewMemberId, session) {
  const no = { offer: false };
  const type = await fsRecurrentType();
  if (!type) return no;
  const { rows } = await pool.query(
    `SELECT to_char(cc.completed_date, 'YYYY-MM-DD') AS completed, to_char(cc.due_date, 'YYYY-MM-DD') AS due
     FROM crew_members cm
     LEFT JOIN users u ON u.id = cm.user_id
     LEFT JOIN crew_competencies cc ON cc.crew_member_id = cm.id AND cc.competency_type_id = $2
     WHERE cm.id = $1 AND cm.type = 'PILOT' AND cm.archived = false AND COALESCE(cc.na, false) = false
       AND ($3::user_role[] IS NULL OR u.role = ANY($3::user_role[]))`,
    [crewMemberId, type.id, type.staff_roles],
  );
  const course = rows[0];
  if (!course) return no;
  const { rows: open } = await pool.query(
    `SELECT 1 FROM checks WHERE crew_member_id = $1 AND check_type = 'FLIGHT_STANDARDS_RECURRENT_TRAINING'
       AND completed_at IS NULL AND archived = false`,
    [crewMemberId],
  );
  if (open.length > 0) return no;

  const due = course.due || (course.completed ? planCourse(type, {}, course.completed)?.due : null) || null;
  const { rows: planned } = await pool.query(
    `SELECT to_char(min(planned_date), 'YYYY-MM-DD') AS next FROM crew_planned_checks
     WHERE crew_member_id = $1 AND check_key IN ('ipc', 'proficiencyCheck') AND planned_date > $2::date + $3::int`,
    [crewMemberId, session, SAME_SESSION_DAYS],
  );
  const next = planned[0].next || addPeriod(session, { number: MONTHS_TO_NEXT_SESSION, unit: 'MONTHS' });
  // Valid for the whole of its due date, so a session on that day is in time.
  return { offer: !due || next > due, dueDate: due };
}

module.exports = { refresherBlocksLineCheck, moveRefresherWithLineCheck, fsRecurrentDue, recordFsRecurrent, fsRecurrentOffer };
