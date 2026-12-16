const express = require('express');
const { z } = require('zod');
const pool = require('../../db/pool');
const { rowToCamel, parsePgArray } = require('../../db/serialize');
const { requireAuth } = require('../middleware/auth');
const { ADMIN_ROLES, requireRole, isCaOnlyRole } = require('../middleware/roles');
const { logAction } = require('../lib/audit');
const { saveFile, loadFileData, storeInline, resolveInline, isPointer, pointerKey } = require('../lib/fileStore');
const { resolveAssignee } = require('../lib/assignee');
const { refresherBlocksLineCheck } = require('../lib/linkedExpiry');
const { nextDueRolling, pilotLineCheckDue, statusFor, competencyStatus, addDays, addMonths, localDateString, nextChainDeadline } = require('../lib/currency');
const { createCheckRecord } = require('./checks');
const { fleetOrderError, baseFleet, normaliseCrewFleets } = require('../lib/fleetOrder');
const { exportNamesFor, CA_LINE_CHECK_DASH_8, CA_LINE_CHECK_FOKKER_100 } = require('../lib/exportNames');
const { isPlausibleDate, isFutureDate } = require('../lib/dates');
const { batchLoader } = require('../lib/batch');
const { epAssigneeError } = require('../lib/epApproval');
const { PILOT_CLEARANCE_STAGES, CA_CLEARANCE_STAGES, isClearanceSigner } = require('../lib/clearance');

const FLEET_VALUES = ['DASH_8', 'FOKKER_100', 'METRO_23', 'CA_DASH_8', 'CA_FOKKER_100'];

const router = express.Router();

// Crew (already-qualified line pilots/cabin attendants, tracked for
// recurrency) is a separate concept from trainees (people going through
// initial qualification) - see 0018 migration comment. Restricted to
// HOTC/HOFO/Flight Ops Admin for now, same as Staff/Archive - plus Cabin
// Attendant Manager, who is additionally let in but scoped to cabin
// attendant records only (see isCaOnlyRole checks below) and blocked
// entirely from the lifecycle/admin-only routes (create, archive/unarchive,
// delete, clearances, converting a planned check into a real one).
router.use(requireAuth);
router.use(requireRole(...ADMIN_ROLES, 'CA_MANAGER'));

function blockCaManager(req, res, next) {
  if (req.user.role === 'CA_MANAGER') return res.status(403).json({ error: 'Forbidden' });
  next();
}

// A Cabin Attendant Manager reaching this far (past the router-wide gate
// above) may only ever see/touch cabin attendant crew - never a pilot.
function forbiddenForCaManager(req, member) {
  return isCaOnlyRole(req.user) && member.type !== 'CABIN_ATTENDANT';
}

// Some crew members are also staff accounts (e.g. a Training Captain who is
// themselves subject to recurrent currency) - when crew_members.user_id
// links to one, their name is read live from the users table instead of
// the crew member's own (possibly stale) copy, so an amendment on the
// Staff page carries straight over without re-entry.
//
// fleets is deliberately NOT overlaid from the linked user: users.fleets is
// fleet *access* (which fleets a staff member administers/can be assigned
// checks for - HOTC/HOFO always have all of them), a different concept
// from a crew member's *personal* fleet (what aircraft they themselves fly
// and need checked on). Overlaying it used to clobber e.g. an HOTC's own
// crew profile fleet with "every fleet", leaving no way to tell which
// simulator form applied to them - see crew_members.fleets, set directly
// on this profile regardless of any staff link.
const CREW_SELECT = `
  SELECT crew_members.*, u.name AS linked_user_name, u.role AS linked_user_role, u.check_access AS linked_check_access
  FROM crew_members
  LEFT JOIN users u ON u.id = crew_members.user_id
`;

function serializeCrewMember(row) {
  const m = rowToCamel(row);
  const isLinked = !!m.userId;
  const { linkedUserName, linkedUserRole, linkedCheckAccess, ...rest } = m;
  return {
    ...rest,
    fleets: parsePgArray(rest.fleets),
    name: isLinked ? linkedUserName : `${rest.firstName} ${rest.lastName}`,
    isLinked,
    // The staff role this crew member is already linked to, if any - lets
    // callers (e.g. UpgradePicker.jsx) exclude candidates already senior to
    // a given upgrade tier (a Check Captain doesn't need a Training Captain
    // Upgrade form, etc).
    linkedRole: isLinked ? linkedUserRole : null,
    // Needed alongside linkedRole to decide Ground Instructor Check
    // eligibility (see lib/roles.js isGroundInstructorCheckEligible, which
    // checks EMERGENCY_PROCEDURES checkAccess as well as role) - surfaced
    // so the crew profile's own Specialist Training tab can apply the same
    // eligibility rule as the Staff page without a second fetch.
    linkedCheckAccess: isLinked ? parsePgArray(linkedCheckAccess) : null,
  };
}

async function findCrewMember(id) {
  const { rows } = await pool.query(`${CREW_SELECT} WHERE crew_members.id = $1`, [id]);
  return rows[0] ? serializeCrewMember(rows[0]) : null;
}

// Archived crew records must be retained unaltered - the only way back to
// an editable state is the dedicated unarchive route below, which is
// deliberately exempt from this guard.
function assertNotArchived(member, res) {
  if (member.archived) {
    res.status(403).json({ error: 'This crew member is archived - unarchive them first to make changes' });
    return false;
  }
  return true;
}

// Deliberately excludes archived checks. A completed check only ever gets
// archived one of two ways: auto-superseded the moment a newer one of the
// same type/variant completes (see checks.js PATCH /:id), or manually
// archived by an admin - either way, "archived" means "no longer the
// current record" everywhere else in this app (the Dates tab, the archive
// browse views, etc.), so this must honour that too. Omitting this filter
// was a real bug: any leftover archived check with a later completed_at
// than the genuinely-current one (e.g. stale seed/mock data left on a
// crew profile that was later repurposed for a real person) would
// silently win here and corrupt that crew member's due date - reported
// live for Garry Underwood (pilot), but this function is shared by both
// pilot and cabin attendant currency, so it was never pilot-only.
//
// Every per-person lookup below goes through a batch loader (lib/batch.js):
// the roster views ask the same question for every crew member at once, so
// each lookup runs as one query for everyone rather than one per person.
const lastCompletedLoaders = new Map();
function lastCompletedCheck(crewMemberId, checkType, variant) {
  const cacheKey = `${checkType}|${variant || ''}`;
  if (!lastCompletedLoaders.has(cacheKey)) {
    lastCompletedLoaders.set(cacheKey, batchLoader(async (ids) => {
      const params = [ids, checkType];
      let variantClause = '';
      if (variant) {
        params.push(variant);
        variantClause = `AND details->>'variant' = $${params.length}`;
      }
      const { rows } = await pool.query(
        `SELECT DISTINCT ON (crew_member_id) crew_member_id, completed_at FROM checks
         WHERE crew_member_id = ANY($1::uuid[]) AND check_type = $2 ${variantClause} AND completed_at IS NOT NULL AND archived = false
         ORDER BY crew_member_id, completed_at DESC`,
        params,
      );
      return new Map(rows.map((r) => [r.crew_member_id, r.completed_at]));
    }));
  }
  return lastCompletedLoaders.get(cacheKey)(crewMemberId).then((completedAt) => completedAt || null);
}

// A two-part Metro IPC counts as done on the date of its RNP part (the IPC clock),
// but as a proficiency check on the date of its first (simulator) part. This is
// that first date for the pilot's latest completed IPC, with its completion time
// so it can be matched to the IPC date used.
const ipcPartLoader = batchLoader(async (ids) => {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (crew_member_id) crew_member_id, completed_at, details->>'part1Date' AS part1_date FROM checks
     WHERE crew_member_id = ANY($1::uuid[]) AND check_type = 'RECURRENT_SIMULATOR' AND details->>'variant' = 'IPC_PC'
       AND completed_at IS NOT NULL AND archived = false
     ORDER BY crew_member_id, completed_at DESC`,
    [ids],
  );
  return new Map(rows.map((r) => [r.crew_member_id, { completedAt: r.completed_at, part1Date: r.part1_date }]));
});

// Form details of the current completed Emergency Procedures check - which
// parts were ticked (Theory/Dash8/Fokker 100/Metro) and the aircraft type -
// so the CSV export can write only the parts actually done.
const epDetailsLoader = batchLoader(async (ids) => {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (crew_member_id) crew_member_id, details FROM checks
     WHERE crew_member_id = ANY($1::uuid[]) AND check_type = 'EMERGENCY_PROCEDURES' AND completed_at IS NOT NULL AND archived = false
     ORDER BY crew_member_id, completed_at DESC`,
    [ids],
  );
  return new Map(rows.map((r) => [r.crew_member_id, r.details]));
});
function lastEpDetails(crewMemberId) {
  return epDetailsLoader(crewMemberId).then((details) => details || null);
}

// Every completed Cabin Attendant Line Check, newest first, with the
// aircraft it was conducted on (details.actype, see CaChecks.jsx
// AIRCRAFT_TYPES). Archived rows are included: completing a new check
// archives every earlier one regardless of aircraft (see checks.js
// supersede), so the other aircraft's last check only survives there.
const caHistoryLoader = batchLoader(async (ids) => {
  const { rows } = await pool.query(
    `SELECT crew_member_id, completed_at, archived, details->>'actype' AS actype FROM checks
     WHERE crew_member_id = ANY($1::uuid[]) AND check_type = 'CABIN_ATTENDANT_LINE_CHECK' AND completed_at IS NOT NULL
     ORDER BY completed_at DESC`,
    [ids],
  );
  return groupBy(rows, 'crew_member_id');
});
function caLineCheckHistory(crewMemberId) {
  return caHistoryLoader(crewMemberId).then((history) => history || []);
}

// Aircraft of any in-progress (issued, not yet completed) Cabin Attendant
// Line Check forms - '' where none was chosen yet.
const caInProgressLoader = batchLoader(async (ids) => {
  const { rows } = await pool.query(
    `SELECT crew_member_id, COALESCE(details->>'actype', '') AS actype FROM checks
     WHERE crew_member_id = ANY($1::uuid[]) AND check_type = 'CABIN_ATTENDANT_LINE_CHECK' AND completed_at IS NULL AND archived = false`,
    [ids],
  );
  return groupBy(rows, 'crew_member_id');
});
function inProgressCaLineCheckAircraft(crewMemberId) {
  return caInProgressLoader(crewMemberId).then((rows) => (rows || []).map((r) => r.actype));
}

// Groups rows into a Map of key -> array, keeping the query's row order.
function groupBy(rows, key) {
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r[key])) map.set(r[key], []);
    map.get(r[key]).push(r);
  }
  return map;
}

const CA_AIRCRAFT = { DASH_8: 'Dash 8', FOKKER_100: 'Fokker 100' };

// Cabin Attendant Line Check, tracked per aircraft - per the operator's
// explicit rule: every cabin attendant needs a line check every 365 days; one
// on both fleets has ONE line check a year, alternating aircraft. A check on
// one aircraft is next due on that aircraft 24 months later, and resets the
// other aircraft to 12 months from the same check (check on Fokker 100
// 17/10/2026 -> Fokker 100 due 17/10/2028, Dash 8 due 17/10/2027). A single
// fleet cabin attendant, or one whose last check has no recorded aircraft
// (or only a setup-phase seed date), keeps the plain 365 days.
function caLineCheckCurrency(member, history, planned, trainingGate, inProgressAircraft) {
  const base = [...new Set(member.fleets.map(baseFleet))];
  const hasFokker = base.includes('FOKKER_100');
  const hasDash = base.includes('DASH_8') || !hasFokker;
  const latest = history.find((r) => !r.archived) || null;
  const latestDate = latestOf(latest?.completed_at, member.seedLineCheckDate);
  const checkedFleet = latest && new Date(latest.completed_at) >= new Date(latestDate)
    ? Object.keys(CA_AIRCRAFT).find((f) => CA_AIRCRAFT[f] === latest.actype)
    : undefined;

  const result = {};
  for (const [fleet, key, present] of [['DASH_8', 'lineCheckDash8', hasDash], ['FOKKER_100', 'lineCheckFokker100', hasFokker]]) {
    if (!present) continue;
    let due;
    if (hasDash && hasFokker && checkedFleet) {
      due = addMonths(new Date(latest.completed_at), fleet === checkedFleet ? 24 : 12);
    } else {
      due = nextDueRolling(latestDate);
    }
    const lastOnThisAircraft = history.find((r) => r.actype === CA_AIRCRAFT[fleet]);
    const completed = hasDash && hasFokker && checkedFleet ? lastOnThisAircraft?.completed_at : latestDate;
    const issued = inProgressAircraft.some((a) => a === '' || a === CA_AIRCRAFT[fleet] || !(hasDash && hasFokker));
    result[key] = dueInfo(due, completed || null, planned[key], trainingGate, issued);
  }
  return result;
}

// A planned check's own row (crew_planned_checks) is deleted the moment
// "Create check form" turns it into a real check (see the create-check
// route below) - so once that happens, dueInfo's plannedDate/
// plannedAssignedTo just go back to null with nothing to show for it. This
// tells dueInfo whether an active (non-archived), not-yet-completed check
// of this type already exists, so the UI can say "Check Form Issued"
// instead of the planned note just vanishing.
const inProgressLoaders = new Map();
function hasInProgressCheck(crewMemberId, checkType, variant) {
  const cacheKey = `${checkType}|${variant || ''}`;
  if (!inProgressLoaders.has(cacheKey)) {
    inProgressLoaders.set(cacheKey, batchLoader(async (ids) => {
      const params = [ids, checkType];
      let variantClause = '';
      if (variant) {
        params.push(variant);
        variantClause = `AND details->>'variant' = $${params.length}`;
      }
      const { rows } = await pool.query(
        `SELECT DISTINCT crew_member_id FROM checks
         WHERE crew_member_id = ANY($1::uuid[]) AND check_type = $2 ${variantClause} AND completed_at IS NULL AND archived = false`,
        params,
      );
      return new Map(rows.map((r) => [r.crew_member_id, true]));
    }));
  }
  return inProgressLoaders.get(cacheKey)(crewMemberId).then((found) => !!found);
}

// pilotLineCheckDue below treats lineCheckAnchorDate as "check zero" (the
// pilot's own initial Check to Line) and counts every completed
// PILOT_LINE_CHECK since as one more 12-month cycle on top of it - so a
// completed check on or before the anchor itself must NOT be counted, or
// it's counted twice (once implicitly via the anchor, once explicitly via
// this count), overshooting the due date by a full year. This only bites
// when a pilot's very first real check gets backfilled at/before whatever
// anchor date is already on file - the normal case (checks always
// completed after the anchor, since it's set once at hire) was never
// affected either way.
//
// Counts cycles met, not raw records: each yearly window after the anchor
// (anchor+0..12 months, 12..24, and so on) can only be met once, and a
// completion can only ever meet the earliest cycle not yet met. Counting
// every record separately let a second completion in the same window (e.g.
// a backfilled check a day after the anchor, then the real one 12 months
// on) push the next due date a whole extra year out - 24 months instead
// of 365 days.
//
// The Line Check record filed automatically from a completed Check to Line
// (ctl.js, trainees.js promote-to-crew) is that same Check to Line event, not a
// yearly Line Check - it lands a day or so after the anchor date (the anchor is
// a local calendar date, the check a timestamp). It's skipped by ignoring
// anything within 3 days of the anchor, otherwise it counted as the first
// yearly check and pushed the next due date out to 24 months for every new
// pilot who came through LOFT.
// A pilot's next Line Check: the fixed anniversary of their Check to Line
// (pilotLineCheckDue) - but never later than 365 days after the Line Check they
// last completed, per the operator. A check done well ahead of its
// anniversary used to leave the next one well over a year away (560 days in
// one case); now the anniversary still applies unless that would stretch past
// 365 days. With no anniversary on file it's simply 365 days from the last.
function pilotLineCheckNextDue(anchorDate, completedCount, lastCompleted) {
  const anniversary = pilotLineCheckDue(anchorDate, completedCount);
  const rolling = nextDueRolling(lastCompleted);
  if (anniversary && rolling) return anniversary < rolling ? anniversary : rolling;
  return anniversary || rolling;
}

const pilotLineCheckDatesLoader = batchLoader(async (ids) => {
  const { rows } = await pool.query(
    `SELECT crew_member_id, completed_at FROM checks
     WHERE crew_member_id = ANY($1::uuid[]) AND check_type = 'PILOT_LINE_CHECK' AND completed_at IS NOT NULL
     ORDER BY completed_at ASC`,
    [ids],
  );
  return groupBy(rows, 'crew_member_id');
});

async function completedPilotLineCheckCount(crewMemberId, anchorDate) {
  const allRows = (await pilotLineCheckDatesLoader(crewMemberId)) || [];
  if (!anchorDate) return allRows.length;
  const anchor = new Date(anchorDate);
  const afterCheckToLine = new Date(anchor.getTime() + 3 * 24 * 60 * 60 * 1000);
  const rows = allRows.filter((r) => new Date(r.completed_at) > afterCheckToLine);
  let met = 0;
  for (const r of rows) {
    const completed = new Date(r.completed_at);
    let window = 1;
    while (completed > addMonths(anchor, 12 * window)) window += 1;
    met = Math.max(met, Math.min(met + 1, window));
  }
  return met;
}

// A "new hire" crew profile is linked to its trainee record (see POST /
// newHire handling) so this can tell whether they've actually started -
// a trainee who hasn't finished ground school yet shouldn't be flagged
// overdue on EP/IPC/PC/Line Check just because they've never done one;
// they haven't been trained for it yet. NA'd items (see the Ground
// School First Aid toggle) don't count as outstanding.
const incompleteGroundSchoolLoader = batchLoader(async (ids) => {
  const { rows } = await pool.query(
    `SELECT DISTINCT t.id FROM trainees t
     JOIN ground_school_items gsi ON gsi.fleet = t.fleet AND gsi.syllabus_id IS NOT DISTINCT FROM t.syllabus_id
     LEFT JOIN ground_school_progress gsp ON gsp.ground_school_item_id = gsi.id AND gsp.trainee_id = t.id
     WHERE t.id = ANY($1::uuid[]) AND gsi.required = true
       AND gsp.completed_at IS NULL AND COALESCE((gsp.details->>'na')::boolean, false) = false`,
    [ids],
  );
  return new Map(rows.map((r) => [r.id, true]));
});
async function hasIncompleteGroundSchool(traineeId) {
  if (!traineeId) return false;
  return !!(await incompleteGroundSchoolLoader(traineeId));
}

// Whether this crew member still has an active (non-archived) linked
// trainee record - i.e. genuinely still going through LOFT rather than
// just historically linked to one. See withCurrency's use of this: IPC,
// Line Check and Refresher Training don't apply yet while someone's still
// in LOFT, regardless of where ground school itself is up to (that only
// covers the earlier phase - see hasIncompleteGroundSchool above), so
// those shouldn't show as overdue just because they've never been done.
const traineeArchivedLoader = batchLoader(async (ids) => {
  const { rows } = await pool.query('SELECT id, archived FROM trainees WHERE id = ANY($1::uuid[])', [ids]);
  return new Map(rows.map((r) => [r.id, r.archived]));
});
async function isInLoft(traineeId) {
  if (!traineeId) return false;
  return (await traineeArchivedLoader(traineeId)) === false;
}

// An existing crew member sent back to LOFT for an upgrade or fleet
// conversion (see trainees.js POST / - sourceCrewMemberId) gets a trainee
// record that points *at* them (trainees.source_crew_member_id) - the
// reverse of the usual crew_members.trainee_id link. That merge only
// happens once Check to Line completes (see trainees.js promote-to-crew),
// so until then this crew profile's own trainee_id stays whatever it
// already was (usually null) and the ground-school/in-LOFT gating below
// would otherwise be blind to the upgrade entirely - e.g. an FO's Line
// Check reading overdue while they're mid-Captain-upgrade in LOFT, since
// that Line Check is about to be superseded by their new Check to Line
// anyway. Reported live for Mathew Joubert (FO-to-Captain upgrade).
const activeUpgradeLoader = batchLoader(async (ids) => {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (source_crew_member_id) source_crew_member_id, id FROM trainees
     WHERE source_crew_member_id = ANY($1::uuid[]) AND archived = false
     ORDER BY source_crew_member_id, created_at DESC`,
    [ids],
  );
  return new Map(rows.map((r) => [r.source_crew_member_id, r.id]));
});
function activeUpgradeTraineeId(crewMemberId) {
  return activeUpgradeLoader(crewMemberId).then((id) => id || null);
}

// Same reverse link as activeUpgradeTraineeId, but not restricted to a
// still-in-progress record, and not just the single most recent one - a
// career can carry several of these (initial onboarding, an FO-to-Captain
// upgrade, a later fleet conversion), each pointing at its own trainee
// record, and none of them ever get backfilled onto
// crew_members.trainee_id (see the comment above) - so every one of their
// completed Check to Line/Landing Assessment/flights would otherwise be
// unreachable from this crew profile forever, not just the latest.
// Reported live for Mathew Joubert - his completed LOFT paperwork looked
// to have "vanished" once promote-to-crew archived the trainee record it
// lived under. Exposed to the frontend as loftTraineeIds below (most
// recent first); printCrewFile.js's Print file feature is the consumer -
// it needs the whole career's worth of LOFT paperwork, not just the
// latest cycle.
const linkedTraineesLoader = batchLoader(async (ids) => {
  const { rows } = await pool.query(
    'SELECT id, source_crew_member_id FROM trainees WHERE source_crew_member_id = ANY($1::uuid[]) ORDER BY created_at DESC',
    [ids],
  );
  return groupBy(rows, 'source_crew_member_id');
});
async function allLinkedTraineeIds(crewMemberId, directTraineeId) {
  const rows = (await linkedTraineesLoader(crewMemberId)) || [];
  const ids = rows.map((r) => r.id);
  if (directTraineeId && !ids.includes(directTraineeId)) ids.unshift(directTraineeId);
  return ids;
}

// trainingGate is null/false once nothing's holding this item back, or one
// of 'ground_school' / 'in_loft' / 'new_hire_grace' identifying *why* it's
// not due yet - see trainingGateReason below. Kept distinct from a plain
// boolean so the frontend can show the actual reason (e.g. someone who's
// finished ground school but is still mid-LOFT shouldn't read "ground
// school not yet complete").
function dueInfo(dueDate, completedDate, planned, trainingGate, issued, note) {
  const completed = completedDate ? new Date(completedDate).toISOString() : null;
  const plannedDate = planned?.plannedDate ? new Date(planned.plannedDate).toISOString() : null;
  const plannedAssignedTo = planned?.assignedToName
    ? { id: planned.assignedTo, name: planned.assignedToName, arn: planned.assignedToArn, role: planned.assignedToRole }
    : null;
  // A typed note explaining why this check is currently overdue (e.g.
  // "Awaiting simulator availability") - purely informational, same as
  // plannedDate/plannedAssignedTo above, and can exist independently of
  // whether a date's actually been booked in yet.
  const overdueReason = planned?.reason || null;
  // A manual confirmation that this planned check is actually on the
  // roster, not just planned/booked - see the IPC/PC Spacing tab's
  // "Rostered" button (planning.js). Deliberately separate from
  // plannedDate/plannedAssignedTo, which can exist without this being true.
  const rostered = !!planned?.rostered;
  if (!dueDate) {
    return { dueDate: null, status: trainingGate ? 'in_training' : 'overdue', trainingGate: trainingGate || null, completedDate: completed, plannedDate, plannedAssignedTo, issued: !!issued, note: note || null, overdueReason, rostered };
  }
  return { dueDate: dueDate.toISOString(), status: statusFor(dueDate), trainingGate: trainingGate || null, completedDate: completed, plannedDate, plannedAssignedTo, issued: !!issued, note: note || null, overdueReason, rostered };
}

// Picks which of the (possibly several) training gates above actually
// applies, in priority order, so dueInfo's status/trainingGate reflects the
// real reason rather than always defaulting to the ground-school message -
// e.g. someone who's finished ground school but hasn't finished LOFT yet
// (isInLoft) is "still in LOFT training", not "ground school incomplete".
function trainingGateReason(groundSchoolIncomplete, inLoft, extra) {
  if (groundSchoolIncomplete) return 'ground_school';
  if (inLoft) return 'in_loft';
  return extra || null;
}

// HOTC/HOFO/Flight Ops Admin can note a planned date for an upcoming check
// (e.g. "PC booked for 15 Aug") before it's actually conducted, optionally
// with an examiner/instructor/check pilot already assigned (see the new
// Planning page) - purely informational, shown alongside the computed due
// date on Currency Overview and the crew member's own profile, and used to
// prefill the assignee when the real check is later created.
// Life Jacket/Smoke & Fire/F100 Slide added per the operator's explicit
// request - same planned-date/reason treatment as the four recurrent checks
// above, for the same compliance-record reason (an exported competency
// list should show why something's expired and when it's planned to be
// done, for every expiring item, not just these four).
// lineCheckDash8/lineCheckFokker100 are the cabin attendant equivalents of
// lineCheck (pilots only now) - one per aircraft, see caLineCheckCurrency.
const PLANNED_CHECK_KEYS = ['emergencyProcedures', 'ipc', 'proficiencyCheck', 'lineCheck', 'lineCheckDash8', 'lineCheckFokker100', 'lifeJacket', 'smokeFireTraining', 'f100SlideTraining'];

const EP_PLANNED_CHECK_KEYS = ['emergencyProcedures', 'lifeJacket', 'smokeFireTraining', 'f100SlideTraining'];

// Maps a planned-check key to what the real check record needs once the
// "Create check form" button (see the create-check route below) turns it
// into an actual check: the checks.check_type value, and - for
// RECURRENT_SIMULATOR, which covers both PC and IPC under one checkType -
// the details.variant ProficiencyChecks.jsx filters on.
const CHECK_KEY_TO_CHECK_TYPE = {
  emergencyProcedures: () => ({ checkType: 'EMERGENCY_PROCEDURES' }),
  ipc: () => ({ checkType: 'RECURRENT_SIMULATOR', variant: 'IPC_PC' }),
  proficiencyCheck: () => ({ checkType: 'RECURRENT_SIMULATOR', variant: 'PC' }),
  lineCheck: (crewType) => ({ checkType: crewType === 'CABIN_ATTENDANT' ? 'CABIN_ATTENDANT_LINE_CHECK' : 'PILOT_LINE_CHECK' }),
  lineCheckDash8: () => ({ checkType: 'CABIN_ATTENDANT_LINE_CHECK', fleet: 'CA_DASH_8' }),
  lineCheckFokker100: () => ({ checkType: 'CABIN_ATTENDANT_LINE_CHECK', fleet: 'CA_FOKKER_100' }),
  lifeJacket: () => ({ checkType: 'LIFE_JACKET' }),
  smokeFireTraining: () => ({ checkType: 'SMOKE_FIRE_TRAINING' }),
  f100SlideTraining: () => ({ checkType: 'F100_SLIDE_TRAINING' }),
};

// Mirrors frontend/src/lib/format.js's FLEET_LABELS, but for the plain
// aircraft-type string the check forms themselves store in details.actype
// (see ProficiencyChecks.jsx/CaChecks.jsx AIRCRAFT_TYPES) - the cabin
// attendant fleet values map to the same aircraft type as their pilot
// counterpart, just without the "Cabin" prefix used elsewhere in the UI.
const FLEET_TO_AIRCRAFT_TYPE = {
  DASH_8: 'Dash 8',
  FOKKER_100: 'Fokker 100',
  METRO_23: 'Metro',
  CA_DASH_8: 'Dash 8',
  CA_FOKKER_100: 'Fokker 100',
};

// Matches EpChecks.jsx's EP_TYPES spellings exactly.
const EP_TYPE_FOR_FLEET = {
  DASH_8: 'Dash8',
  FOKKER_100: 'Fokker 100',
  METRO_23: 'Metro',
  CA_DASH_8: 'Dash8',
  CA_FOKKER_100: 'Fokker 100',
};

// Carries the assigned examiner/instructor/check pilot into the same
// details fields each check form's own "assign" pickers already populate
// (see EpChecks.jsx/PilotLineCheck.jsx/CaChecks.jsx reassign() and
// ProficiencyChecks.jsx's onSelect carry-over) - RECURRENT_SIMULATOR (PC/IPC)
// keys these as examinerName/examinerArn, everything else as assessor/assessorArn.
function assessorDetailsFor(checkType, assignedToId, assignee) {
  if (!assignedToId) return {};
  if (checkType === 'RECURRENT_SIMULATOR') {
    return { assessor: assignee.assignedToName, examinerName: assignee.assignedToName, examinerArn: assignee.assignedToArn };
  }
  return { assessorId: assignedToId, assessor: assignee.assignedToName, assessorArn: assignee.assignedToArn };
}

const plannedDatesLoader = batchLoader(async (ids) => {
  const { rows } = await pool.query(
    'SELECT crew_member_id, check_key, planned_date, assigned_to, assigned_to_name, assigned_to_arn, assigned_to_role, reason, rostered FROM crew_planned_checks WHERE crew_member_id = ANY($1::uuid[])',
    [ids],
  );
  return groupBy(rows, 'crew_member_id');
});
async function plannedDatesFor(crewMemberId) {
  const rows = (await plannedDatesLoader(crewMemberId)) || [];
  return Object.fromEntries(rows.map((r) => [r.check_key, {
    plannedDate: r.planned_date,
    assignedTo: r.assigned_to,
    assignedToName: r.assigned_to_name,
    assignedToArn: r.assigned_to_arn,
    assignedToRole: r.assigned_to_role,
    reason: r.reason,
    rostered: r.rostered,
  }]));
}

// Quick-add lets an admin seed a crew member's currency clock with a date
// (e.g. "last EP date") without a real check ever having been conducted
// through this app - stored directly on crew_members (seed_ep_date etc.),
// not as a synthetic checks row. Once a real check is completed, its date
// naturally takes over since it'll be later than the one-off seed date.
function latestOf(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return new Date(a) > new Date(b) ? a : b;
}

const CURRENCY_LABELS = {
  emergencyProcedures: 'Emergency Procedures',
  ipc: 'IPC',
  proficiencyCheck: 'Proficiency Check',
  lineCheck: 'Line Check',
  lineCheckDash8: CA_LINE_CHECK_DASH_8,
  lineCheckFokker100: CA_LINE_CHECK_FOKKER_100,
  lifeJacket: 'Life Jacket Training',
  smokeFireTraining: '3 Yearly Smoke & Fire',
  f100SlideTraining: 'F100 Slide Training',
};

// The 3 new safety-equipment checks grouped with Emergency Procedures under
// the crew profile's new "Emergency Procedures & Safety Equipment" tab (see
// CrewDetail.jsx) - kept out of the Expiration tab's own badge (see
// urgentCoreItemsFor below), which only ever covers EP/IPC/PC/Line Check/
// Medical, since there'd be nowhere on that tab to show them.
const SAFETY_EQUIPMENT_LABELS = [CURRENCY_LABELS.lifeJacket, CURRENCY_LABELS.smokeFireTraining, CURRENCY_LABELS.f100SlideTraining];

// Every active competency type applies to every crew member automatically
// (see 0037_competency_types.sql) - this is a LEFT JOIN so a type with no
// dates entered yet for this person still comes back (with nulls), rather
// than requiring a crew_competencies row to already exist.
async function activeCompetencies(crewMemberId, crewType, crewFleets) {
  const { rows } = await pool.query(
    `SELECT ct.name, cc.due_date, cc.planned_date, cc.completed_date, COALESCE(cc.na, false) AS na, cc.reason
     FROM competency_types ct
     LEFT JOIN crew_competencies cc ON cc.competency_type_id = ct.id AND cc.crew_member_id = $1
     WHERE ct.archived = false AND (ct.applies_to IS NULL OR ct.applies_to = $2)
       AND (ct.fleets IS NULL OR ct.fleets && $3::fleet[])
       AND (ct.staff_roles IS NULL OR EXISTS (
         SELECT 1 FROM crew_members cm JOIN users u ON u.id = cm.user_id WHERE cm.id = $1 AND u.role = ANY(ct.staff_roles)
       ))
       AND ct.syllabus_id IS NOT DISTINCT FROM (SELECT syllabus_id FROM crew_members WHERE id = $1)
     UNION ALL
     SELECT cc.name, cc.due_date, cc.planned_date, cc.completed_date, COALESCE(cc.na, false) AS na, cc.reason
     FROM crew_competencies cc
     WHERE cc.crew_member_id = $1 AND cc.competency_type_id IS NULL AND cc.archived = false`,
    [crewMemberId, crewType, crewFleets],
  );
  return rows;
}

// The single place that decides "does this need a highlight" - a recurrent
// check or competency counts as urgent when it's overdue or due within the
// soon-window. A planned date doesn't remove it from this list (an admin
// who's already booked it in still needs to see it's due) - it's just
// carried through so the UI can show "Planned for X" alongside the status.
// Reused by the Crew roster row, Currency Overview, and the crew profile's
// own Expiry tab highlight, so all three agree on the same definition.
function isUrgent(status) {
  return status === 'overdue' || status === 'important' || status === 'due_soon' || status === 'approaching' || status === 'not_completed';
}

// Shared by urgentItemsFor (below, filtered to just what needs attention)
// and allItemsFor (Currency Overview's "show me everyone" view) - both
// agree on the same underlying item list, just with a different filter
// applied afterwards.
// Refresher Training runs on exactly the same clock as the pilot Line
// Check itself - 365 days from Check to Line, then 365 days from whichever
// Line Check was most recently completed, per the operator's explicit
// rule. Previously this only ever computed a single fixed anchor+365
// default and never re-based after a subsequent Line Check, so a pilot who
// came out of LOFT and had already had one or more real Line Checks since
// would show Refresher Training as overdue/not-yet-completed off a long-
// stale date instead of their actual next anniversary. Reuses the Line
// Check's own already-correct due date (currency.lineCheck.dueDate, see
// pilotLineCheckDue/nextDueRolling above) rather than recomputing the same
// rule twice. Only kicks in when nothing has actually been entered against
// Refresher Training itself yet - a real completed/due date always wins.
function withRefresherDefaultDue(member, name, dueDate, lineCheckDueDate) {
  if (name === 'Refresher Training' && !dueDate && member.type === 'PILOT' && lineCheckDueDate) {
    return new Date(lineCheckDueDate);
  }
  return dueDate;
}

const NEW_HIRE_GRACE_DAYS = 182; // ~6 months

// A pilot crew member flagged new_hire_pilot (see 0087 migration) hasn't
// had the chance to sit a recurrent Proficiency Check or Refresher Training
// yet - hold off flagging either overdue until 6 months after their Check
// to Line (line_check_anchor_date, the anchor their whole recurrency clock
// is built from), per the operator's explicit request. Before Check to Line
// even completes there's no anchor date to compute from yet, so grace stays
// active unconditionally until one is set. Only ever suppresses the "never
// done one" case - see the call sites below, which still let a real
// completed date win regardless of this flag.
function newHireGraceActive(member) {
  if (!member.newHirePilot) return false;
  if (!member.lineCheckAnchorDate) return true;
  return new Date() < addDays(new Date(member.lineCheckAnchorDate), NEW_HIRE_GRACE_DAYS);
}

// Returns the two source lists separately (rather than one flat array)
// so callers can decide whether they need just the core recurrent checks,
// just the competencies (see urgentCompetencyItemsFor - drives the new
// Competencies tab's own "⚠" warning, independent of the Expiration tab's),
// or both combined (urgentItemsFor/allItemsFor below, unchanged from the
// caller's point of view).
async function itemsFor(member, currency, inLoft) {
  const fromCurrency = Object.entries(currency)
    .filter(([, info]) => !!info)
    .map(([key, info]) => ({
      label: CURRENCY_LABELS[key] || key,
      status: info.status,
      dueDate: info.dueDate,
      completedDate: info.completedDate,
      plannedDate: info.plannedDate,
      plannedAssignedToName: info.plannedAssignedTo?.name || null,
      issued: info.issued,
      overdueReason: info.overdueReason,
      // Whether the plan above has actually been confirmed on the roster
      // (see crew_planned_checks.rostered / Planning.jsx's "Mark rostered"
      // button) - distinct from merely having a plannedDate/assignee, both
      // of which can exist without this being true yet. Competencies have
      // no equivalent concept, so this is only ever set here.
      rostered: info.rostered,
      // e.g. Proficiency Check's "no PC completed yet" estimate note -
      // surfaced the same way DueBadge.jsx already shows it on the crew
      // profile itself, so Currency Overview doesn't silently drop it.
      note: info.note,
    }));

  // Includes ad-hoc competencies now (see activeCompetencies above) - a
  // one-off competency assigned to just this crew member (CrewDetail.jsx's
  // Competencies tab) needs to show up here too, the same as every
  // catalog-driven one already did, so it reaches Currency Overview and the
  // Home dashboard's Needs Attention list rather than only being visible on
  // the crew member's own profile.
  const competencies = await activeCompetencies(member.id, member.type, member.fleets);
  const newHireGrace = newHireGraceActive(member);
  const fromCompetencies = competencies
    .filter((c) => !c.na)
    .map((c) => {
      const dueDate = withRefresherDefaultDue(member, c.name, c.due_date, currency.lineCheck?.dueDate);
      // See newHireGraceActive above - Refresher Training is the other half
      // of the operator's "PC and Refresher Training" new-hire grace period.
      // Also suppressed for anyone still genuinely in LOFT (see isInLoft) -
      // it isn't due until well after their first Line Check, regardless of
      // whether they were specifically flagged new_hire_pilot.
      const suppressed = c.name === 'Refresher Training' && !c.completed_date && (newHireGrace || inLoft);
      // Refresher done for the coming line check: completed after the last one.
      const lastLineCheck = currency.lineCheck?.completedDate;
      const refresherDone = c.name === 'Refresher Training' && member.type === 'PILOT' && !!c.completed_date
        && (!lastLineCheck || localDateString(new Date(c.completed_date)) > localDateString(new Date(lastLineCheck)));
      return {
        refresherDone,
        label: c.name,
        status: suppressed ? 'in_training' : competencyStatus(dueDate),
        dueDate,
        completedDate: c.completed_date,
        plannedDate: c.planned_date,
        overdueReason: c.reason,
      };
    });

  return { fromCurrency, fromCompetencies };
}

// The five list builders below all derive from one itemsFor result (computed
// once per person in withCurrency) rather than each re-running itemsFor's
// competency query.
function urgentItemsFor({ fromCurrency, fromCompetencies }) {
  return [...fromCurrency, ...fromCompetencies].filter((i) => isUrgent(i.status));
}

// Every recurrent check and competency, whatever its status - Currency
// Overview shows the whole roster's picture (not just problems) so
// "everything's fine" is as visible as "this is overdue".
function allItemsFor({ fromCurrency, fromCompetencies }) {
  return [...fromCurrency, ...fromCompetencies];
}

// Competencies only, excluding Medical (which has its own dedicated tab and
// stays part of the Expiration tab's top block, not the Competencies list -
// see CrewDetail.jsx) - drives the Competencies tab's own "⚠" warning,
// independent of the Expiration tab's, now that they live on separate tabs.
function urgentCompetencyItemsFor({ fromCompetencies }) {
  return fromCompetencies.filter((i) => i.label !== 'Medical' && isUrgent(i.status));
}

// EP/IPC/PC/Line Check plus Medical (a competency_types row, but shown in
// the Expiration tab's top block rather than the Competencies list - see
// CrewDetail.jsx) - drives the Expiration tab's own "⚠" warning,
// independent of the Competencies tab's above.
function urgentCoreItemsFor({ fromCurrency, fromCompetencies }) {
  const medical = fromCompetencies.filter((i) => i.label === 'Medical');
  const core = fromCurrency.filter((i) => !SAFETY_EQUIPMENT_LABELS.includes(i.label));
  return [...core, ...medical].filter((i) => isUrgent(i.status));
}

// Emergency Procedures plus the 3 safety-equipment checks it's grouped with
// on the crew profile's own tab (see CrewDetail.jsx) - drives that tab's
// own "⚠" warning icon, independent of the Expiration tab's above (which
// deliberately excludes these three).
function urgentSafetyEquipmentItemsFor({ fromCurrency }) {
  const labels = [CURRENCY_LABELS.emergencyProcedures, ...SAFETY_EQUIPMENT_LABELS];
  return fromCurrency.filter((i) => labels.includes(i.label) && isUrgent(i.status));
}

// Fetches/computes Life Jacket, Smoke & Fire Training and F100 Slide
// Training the same way EP/IPC/etc. are computed above, but shared between
// the pilot and cabin attendant branches of withCurrency below since all
// three apply to either crew type identically (no seed dates - these are
// new check types with no pre-app history to backfill).
// The date entered against the Ground School "F100 Slide Training (3 yearly)"
// item (ground_school_items.currency_key) for any LOFT trainee record linked to
// this crew member - someone transferring onto the Fokker 100 does it as part
// of their ground school, and that date is their F100 slide training from then
// on. The latest valid date wins. Dates are checked here rather than cast in
// SQL so a mistyped value can't fail the whole roster query.
// The same goes for the other Ground School courses marked with a currency_key:
// the Wet Drill (Life Jacket Training) and the 3 Yearly Fire and Smoke
// (Smoke & Fire Training). Each key's latest valid date across the person's
// linked LOFT trainee records, as { KEY: 'YYYY-MM-DD' }.
const groundSchoolDatesLoader = batchLoader(async (traineeIds) => {
  const { rows } = await pool.query(
    `SELECT gsp.trainee_id, gsi.currency_key, gsp.details->>'completedDate' AS raw
     FROM ground_school_progress gsp
     JOIN ground_school_items gsi ON gsi.id = gsp.ground_school_item_id
     WHERE gsi.currency_key IS NOT NULL AND gsp.trainee_id = ANY($1::uuid[])`,
    [traineeIds],
  );
  const best = new Map();
  for (const r of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.raw || '') || !isPlausibleDate(r.raw)) continue;
    const byKey = best.get(r.trainee_id) || {};
    if (!byKey[r.currency_key] || r.raw > byKey[r.currency_key]) byKey[r.currency_key] = r.raw;
    best.set(r.trainee_id, byKey);
  }
  return best;
});
async function groundSchoolDates(traineeIds) {
  const perTrainee = await Promise.all((traineeIds || []).map((id) => groundSchoolDatesLoader(id)));
  const merged = {};
  for (const byKey of perTrainee.filter(Boolean)) {
    for (const [key, date] of Object.entries(byKey)) merged[key] = latestOf(merged[key] || null, date);
  }
  return merged;
}

async function safetyEquipmentCurrency(member, planned, traineeIds) {
  const [lifeJacketCheckDate, smokeFireCheckDate, f100CheckDate, groundDates, lifeJacketIssued, smokeFireIssued, f100SlideIssued] = await Promise.all([
    lastCompletedCheck(member.id, 'LIFE_JACKET'),
    lastCompletedCheck(member.id, 'SMOKE_FIRE_TRAINING'),
    lastCompletedCheck(member.id, 'F100_SLIDE_TRAINING'),
    groundSchoolDates(traineeIds),
    hasInProgressCheck(member.id, 'LIFE_JACKET'),
    hasInProgressCheck(member.id, 'SMOKE_FIRE_TRAINING'),
    hasInProgressCheck(member.id, 'F100_SLIDE_TRAINING'),
  ]);
  // For each of these, whichever is later: a completed check, or the date
  // entered on the matching Ground School course.
  const lifeJacketChk = latestOf(lifeJacketCheckDate, groundDates.LIFE_JACKET || null);
  const smokeFireChk = latestOf(smokeFireCheckDate, groundDates.SMOKE_FIRE_TRAINING || null);
  const f100GroundDate = groundDates.F100_SLIDE_TRAINING || null;
  const f100SlideChk = latestOf(f100CheckDate, f100GroundDate);
  // Once-off, per the operator's explicit rule ("once completed it is not
  // required to be done again") - a 100-year rolling window stands in for
  // "no expiry" rather than adding a whole separate never-expires code path
  // through dueInfo/statusFor for just this one check.
  const lifeJacket = dueInfo(nextDueRolling(lifeJacketChk, 36500), lifeJacketChk, planned.lifeJacket, null, lifeJacketIssued);
  // 3-yearly, per the operator's explicit rule.
  const smokeFireTraining = dueInfo(nextDueRolling(smokeFireChk, 1095), smokeFireChk, planned.smokeFireTraining, null, smokeFireIssued);
  // Fokker 100 specific - only tracked for crew actually on that fleet, so
  // it never falsely reads "overdue" for someone who'll never need it.
  // itemsFor's fromCurrency mapping already skips a null entry here (see
  // its `.filter(([, info]) => !!info)`), same as any other optional
  // currency field.
  // Also shown once the Ground School date has been entered, even before the
  // transfer is complete and their fleets change.
  const isFokker100 = member.fleets?.includes('FOKKER_100') || member.fleets?.includes('CA_FOKKER_100') || !!f100GroundDate;
  const f100SlideTraining = isFokker100 ? dueInfo(nextDueRolling(f100SlideChk, 1095), f100SlideChk, planned.f100SlideTraining, null, f100SlideIssued) : null;
  return { lifeJacket, smokeFireTraining, f100SlideTraining };
}

// A single crew member's reply: the licence photo and current medical
// certificate may be held in S3 (the column then holds a pointer), so turn them
// back into the image/PDF the screens expect. Not used for the roster list,
// which leaves both out.
async function withCurrencyAndFiles(member) {
  const out = await withCurrency(member);
  const [licencePhoto, medicalDocument] = await Promise.all([
    resolveInline(out.licencePhoto), resolveInline(out.medicalDocument),
  ]);
  return { ...out, licencePhoto, medicalDocument };
}

async function withCurrency(member) {
  const [planned, upgradeTraineeId, loftTraineeIds] = await Promise.all([
    plannedDatesFor(member.id), activeUpgradeTraineeId(member.id), allLinkedTraineeIds(member.id, member.traineeId),
  ]);
  // See activeUpgradeTraineeId above - falls back to an in-progress upgrade
  // trainee record when this crew profile has no direct trainee_id link of
  // its own (the normal case once someone's already on the Crew roster).
  const effectiveTraineeId = member.traineeId || upgradeTraineeId;
  const inLoft = await isInLoft(effectiveTraineeId);
  let currency;
  // Only set for pilots - see lastPcOnly below and planning.js's IPC/PC
  // Spacing report, the sole consumer.
  let ipcPcRaw = null;
  const safetyEquipment = await safetyEquipmentCurrency(member, planned, loftTraineeIds);

  if (member.type === 'PILOT') {
    const [epChk, ipcChk, pcChk, lineCheckCount, lastLineCheckChk, groundSchoolIncomplete, epIssued, ipcIssued, pcIssued, lineCheckIssued, ipcPart] = await Promise.all([
      lastCompletedCheck(member.id, 'EMERGENCY_PROCEDURES'),
      lastCompletedCheck(member.id, 'RECURRENT_SIMULATOR', 'IPC_PC'),
      lastCompletedCheck(member.id, 'RECURRENT_SIMULATOR', 'PC'),
      completedPilotLineCheckCount(member.id, member.lineCheckAnchorDate),
      lastCompletedCheck(member.id, 'PILOT_LINE_CHECK'),
      hasIncompleteGroundSchool(effectiveTraineeId),
      hasInProgressCheck(member.id, 'EMERGENCY_PROCEDURES'),
      hasInProgressCheck(member.id, 'RECURRENT_SIMULATOR', 'IPC_PC'),
      hasInProgressCheck(member.id, 'RECURRENT_SIMULATOR', 'PC'),
      hasInProgressCheck(member.id, 'PILOT_LINE_CHECK'),
      ipcPartLoader(member.id),
    ]);
    const ep = latestOf(epChk, member.seedEpDate);
    const ipc = latestOf(ipcChk, member.seedIpcDate);
    // The true last-PC-only completion - null until a dedicated PC-variant
    // check or seed date actually exists. Once it does, the PC's own
    // 365-day clock rolls off it alone (see pcDueDate below) - a combined
    // IPC+PC does satisfy the PC on the date it's done, but it doesn't push
    // the *next* PC due date out any further than a dedicated PC would have,
    // per the operator's explicit rule: IPC+PC then a dedicated PC 6 months
    // later, repeating, so the PC clock must stay anchored to PC-only
    // completions or it drifts onto the IPC's own 12-month cycle instead.
    // Also surfaced on the member for the IPC/PC Spacing report (see
    // planning.js), which needs the real gap between two distinct checks.
    const lastPcOnly = latestOf(pcChk, member.seedPcDate);
    // Used only for the "never sat a PC yet" grace/estimate logic below -
    // still blended with ipc there, since a brand new hire whose only
    // completed check so far is a combined IPC+PC has genuinely done
    // something and shouldn't read as still in new-hire grace.
    const pc = latestOf(lastPcOnly, ipc);
    // See newHireGraceActive above - a flagged new hire who's never sat a
    // PC yet stays "in training" rather than "overdue" until 6 months past
    // their Check to Line, on top of the ground-school gate above.
    const pcSuppressed = !pc && newHireGraceActive(member);
    // A pilot out of LOFT who's completed their qualifying IPC but has
    // never yet sat a dedicated Proficiency Check - the gap right after
    // finishing LOFT, before their first stand-alone PC - is due one
    // exactly 6 calendar months after that IPC (addMonths, not a 182-day
    // approximation - see addMonths' own comment: the fixed day-count
    // version could land a day or two off the real anniversary and flag it
    // overdue early), not the usual 365-day rolling clock, per the
    // operator's explicit rule that the first PC is done 6 months after
    // the IPC. Checked against ipc (seed-aware, see pc above) rather than
    // the raw ipcChk for the same reason. This only covers that one "never
    // had a real PC" gap; once a dedicated PC-variant check (or a seeded PC
    // date) exists, the normal 365-day clock below (anchored to that PC-only
    // date alone, not the IPC) takes over as before.
    const pcNeverCompleted = !pcChk && !member.seedPcDate;
    const pcDueDateIsFirstEstimate = pcNeverCompleted && !!ipc;
    // The date the IPC counts from as a proficiency check: for a two-part Metro
    // IPC its first part, otherwise the IPC date itself.
    const ipcForPc = (ipc && ipcChk && ipcPart?.part1Date && new Date(ipc).getTime() === new Date(ipcChk).getTime())
      ? new Date(ipcPart.part1Date) : ipc;
    const pcDueDate = pcDueDateIsFirstEstimate ? addMonths(new Date(ipcForPc), 6) : nextDueRolling(lastPcOnly);
    ipcPcRaw = { lastIpc: ipc, lastIpcForPc: ipcForPc, lastPc: lastPcOnly };
    // The 8-month limit between proficiency checks (CASR 121.575): when the
    // two last checks sit close enough together that the next one is due before
    // the IPC's own 12 months, the dedicated PC is due by that earlier date. Left
    // alone in the normal cadence (where the IPC visit is the next check and
    // covers it), and when an IPC is already booked in time.
    let pcDue = pcDueDate;
    let pcNote = pcDueDateIsFirstEstimate ? 'No Proficiency Check completed yet' : null;
    if (ipc && lastPcOnly && pcDue && !ipcIssued) {
      const [earlier, later] = [new Date(ipcForPc), new Date(lastPcOnly)].sort((x, y) => x - y);
      const chain = nextChainDeadline(earlier, later);
      const ipcDue = nextDueRolling(ipc);
      const ipcBookedInTime = planned.ipc?.plannedDate && new Date(planned.ipc.plannedDate) <= chain;
      if (chain < pcDue && (ipcDue.getTime() - chain.getTime()) > 7 * 86400000 && !ipcBookedInTime) {
        pcDue = chain;
        pcNote = 'Due earlier: the next proficiency check must be within 8 months of the last one (CASR 121.575)';
      }
    }
    // Not yet a fully current line pilot - IPC, Line Check and Refresher
    // Training (see itemsFor above) don't apply until LOFT is actually
    // finished, regardless of where ground school itself is up to
    // (groundSchoolIncomplete only covers the earlier phase), per the
    // operator's explicit request. EP is deliberately left out of this gate
    // - EP training happens early in LOFT and should still show as
    // applicable. PC used to be left out too (relying solely on the
    // pcDueDate/pcSuppressed logic below), but that only covers a pilot
    // explicitly flagged new_hire_pilot - a LOFT trainee with no such flag
    // (the normal case) had nothing suppressing PC at all, so it read
    // "overdue" the moment nextDueRolling(null) came back empty, despite
    // never having sat an IPC yet to even start that clock. PC now shares
    // the same in-LOFT gate as IPC/Line Check.
    const loftGateReason = trainingGateReason(groundSchoolIncomplete, inLoft);
    const pcGateReason = trainingGateReason(groundSchoolIncomplete, inLoft, pcSuppressed ? 'new_hire_grace' : null);
    currency = {
      emergencyProcedures: dueInfo(nextDueRolling(ep), ep, planned.emergencyProcedures, groundSchoolIncomplete ? 'ground_school' : null, epIssued),
      ipc: dueInfo(nextDueRolling(ipc), ipc, planned.ipc, loftGateReason, ipcIssued),
      // completedDate shown here is deliberately lastPcOnly, not pc - the
      // due-date math above still rolls off whichever of PC/IPC is more
      // recent (an IPC resets the PC clock too), but the sole Proficiency
      // Check's displayed completed date should only ever reflect a
      // dedicated PC-form completion, never an IPC+PC combined one, per the
      // operator's explicit rule: the IPC line already carries both dates,
      // so showing the IPC's date here too would double up on it.
      proficiencyCheck: dueInfo(pcDue, lastPcOnly, planned.proficiencyCheck, pcGateReason, pcIssued, pcNote),
      // Falls back to the initial Check to Line anchor date when no
      // recurrent Line Check has ever been completed yet. If there's no
      // anchor at all (e.g. a crew profile onboarded without one) but a
      // Line Check has genuinely been completed, that fixed-anniversary
      // calculation has nothing to work from and returns null - fall back
      // to a rolling 365 days from the last completion instead (same rule
      // EP/IPC/PC already use), rather than leaving them stuck reading
      // "never completed" forever despite a real completed check on file.
      lineCheck: dueInfo(pilotLineCheckNextDue(member.lineCheckAnchorDate, lineCheckCount, lastLineCheckChk), lastLineCheckChk || member.lineCheckAnchorDate, planned.lineCheck, loftGateReason, lineCheckIssued),
      ...safetyEquipment,
    };
  } else {
    const [epChk, caLineChecks, epIssued, inProgressAircraft, groundSchoolIncomplete] = await Promise.all([
      lastCompletedCheck(member.id, 'EMERGENCY_PROCEDURES'),
      caLineCheckHistory(member.id),
      hasInProgressCheck(member.id, 'EMERGENCY_PROCEDURES'),
      inProgressCaLineCheckAircraft(member.id),
      hasIncompleteGroundSchool(effectiveTraineeId),
    ]);
    const ep = latestOf(epChk, member.seedEpDate);
    currency = {
      emergencyProcedures: dueInfo(nextDueRolling(ep), ep, planned.emergencyProcedures, groundSchoolIncomplete ? 'ground_school' : null, epIssued),
      ...caLineCheckCurrency(member, caLineChecks, planned, trainingGateReason(groundSchoolIncomplete, inLoft), inProgressAircraft),
      ...safetyEquipment,
    };
  }

  const items = await itemsFor(member, currency, inLoft);
  const allItems = allItemsFor(items);
  const epDetails = await lastEpDetails(member.id);

  return {
    ...member,
    // Surfaced to the frontend so Currency Overview can add an "IN LOFT"
    // remark alongside an overdue/due-soon item, since some of what's
    // flagged there is expected while training is still in progress rather
    // than a real oversight.
    inLoft,
    // See allLinkedTraineeIds above - every trainee record whose Check to
    // Line/Landing Assessment/flights belong to this crew member (direct
    // link and every reverse-linked upgrade/fleet-conversion record),
    // most recent first. Empty for a crew profile that's never been
    // through LOFT at all.
    loftTraineeIds,
    currency,
    urgentItems: urgentItemsFor(items),
    allItems,
    // What the Currency Overview CSV export writes for this person - allItems
    // with each recurrent check under the exact name the rostering system
    // expects (split by aircraft, Emergency Procedures only as the parts
    // ticked on the form) - see lib/exportNames.js.
    exportItems: allItems.flatMap((item) => exportNamesFor(member, item.label, epDetails).map((name) => ({
      name,
      completedDate: item.completedDate,
      dueDate: item.dueDate,
      status: item.status,
      plannedDate: item.plannedDate,
      overdueReason: item.overdueReason,
    }))),
    // Drives the Expiration tab's own "⚠" warning icon (CrewDetail.jsx
    // topTabs) - see urgentCoreItemsFor above.
    urgentCoreItems: urgentCoreItemsFor(items),
    // Drives the Competencies tab's own "⚠" warning icon (CrewDetail.jsx
    // topTabs) - see urgentCompetencyItemsFor above.
    urgentCompetencyItems: urgentCompetencyItemsFor(items),
    // Drives the Emergency Procedures & Safety Equipment tab's own "⚠"
    // warning icon (CrewDetail.jsx topTabs) - see
    // urgentSafetyEquipmentItemsFor above.
    urgentSafetyEquipmentItems: urgentSafetyEquipmentItemsFor(items),
    ipcPcRaw,
  };
}

// Shared by GET / below and the Home Dashboard (dashboard.js) - both need
// the exact same currency computation over the roster, and must never
// disagree about what's overdue/due soon/current.
async function listCrewWithCurrency({ type, archived = false } = {}) {
  const conditions = ['crew_members.archived = $1'];
  const params = [archived];
  if (type) { params.push(type); conditions.push(`crew_members.type = $${params.length}`); }

  const { rows } = await pool.query(
    `${CREW_SELECT} WHERE ${conditions.join(' AND ')} ORDER BY crew_members.last_name ASC`,
    params,
  );
  return Promise.all(rows.map(serializeCrewMember).map(withCurrency));
}

router.get('/', async (req, res) => {
  const { type, archived } = req.query;
  const effectiveType = isCaOnlyRole(req.user) ? 'CABIN_ATTENDANT' : type;
  const members = await listCrewWithCurrency({ type: effectiveType, archived: archived === 'true' });
  // Roster/overview views don't need the (potentially large) base64 licence
  // photo or medical document - only the crew member's own detail page does
  // (see GET /:id).
  res.json(members.map(({ licencePhoto, medicalDocument, ...rest }) => rest));
});

router.get('/:id', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });
  res.json(await withCurrencyAndFiles(member));
});

const quickAddSchema = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  type: z.enum(['PILOT', 'CABIN_ATTENDANT']),
  role: z.enum(['CAPTAIN', 'FIRST_OFFICER', 'CABIN_ATTENDANT']),
  fleets: z.array(z.enum(FLEET_VALUES)).min(1),
  // The crew member's own ARN (distinct from a linked staff account's ARN,
  // if any) - required for pilots so it can be autofilled into check forms
  // (e.g. the Applicant's ARN on an IPC/PC) instead of retyped every time.
  // Cabin attendants don't hold one, so it's optional/ignored for them -
  // see the superRefine below and the insert, which nulls it out for CA.
  arn: z.string().optional(),
  // Seed dates - stored directly on crew_members (see 0028 migration) and
  // merged with any real completed check by withCurrency, rather than
  // creating a synthetic checks row for a check that was never conducted
  // through this app.
  lastEpDate: z.string().optional(),
  lastIpcDate: z.string().optional(),
  lastPcDate: z.string().optional(),
  lineCheckAnchorDate: z.string().optional(),
  lastLineCheckDate: z.string().optional(),
  // Links straight to a staff account at creation, e.g. a Training Captain
  // who is themselves subject to recurrent currency - avoids ever having
  // two separate records (Staff + a hand-typed Crew duplicate) for the
  // same person. See CREW_SELECT/serializeCrewMember for how a linked
  // member's name is then read live from Staff.
  userId: z.string().uuid().nullable().optional(),
  // When set, also creates a matching trainee LOFT record (see the
  // newHire handling in POST / below) - for someone joining who needs to
  // go through initial training/phases, not just be tracked for currency.
  newHire: z.boolean().optional(),
  // Onboarding an already-qualified pilot (rather than growing one from a
  // trainee) has no IPC on file yet to capture this from - lets it be set
  // straight away instead of waiting for their first IPC through this app.
  licencePhoto: z.string().nullable().optional(),
  // Which named syllabus (see syllabi.js) this crew member's Competencies
  // come from - null/omitted means the standard bucket. Scoped to their
  // first ticked fleet, since a named syllabus is always single-fleet.
  syllabusId: z.string().uuid().nullable().optional(),
}).superRefine((d, ctx) => {
  if (d.type === 'PILOT' && !d.arn?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['arn'], message: 'ARN is required for pilots' });
  }
});

// Shared by the single "Quick add crew member" route below and the bulk
// spreadsheet import - one real INSERT path so both stay in lockstep
// instead of two copies of the same SQL drifting apart. Returns
// { error, status? } on failure (never throws for expected failures) or
// { member } on success, so callers can decide how to report it (a single
// res.status(...).json(...) for the one-at-a-time route, or a per-row
// result entry for bulk import).
async function createCrewMemberRecord(rawData, req) {
  const d = { ...rawData, fleets: normaliseCrewFleets(rawData.type, rawData.fleets) };
  const fleetError = fleetOrderError(d.type, d.fleets);
  if (fleetError) return { error: fleetError };

  let rows;
  try {
    ({ rows } = await pool.query(
      `INSERT INTO crew_members (first_name, last_name, type, role, fleets, line_check_anchor_date, seed_ep_date, seed_ipc_date, seed_pc_date, seed_line_check_date, user_id, arn, licence_photo, syllabus_id, new_hire_pilot)
       VALUES ($1, $2, $3, $4, $5::fleet[], $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
      [
        d.firstName,
        d.lastName,
        d.type,
        d.role,
        d.fleets,
        d.type === 'PILOT' ? (d.lineCheckAnchorDate || null) : null,
        d.lastEpDate || null,
        d.type === 'PILOT' ? (d.lastIpcDate || null) : null,
        d.type === 'PILOT' ? (d.lastPcDate || null) : null,
        d.type === 'CABIN_ATTENDANT' ? (d.lastLineCheckDate || null) : null,
        d.userId || null,
        d.type === 'PILOT' ? d.arn : null,
        d.type === 'PILOT' && d.licencePhoto ? await storeInline('licence-photos', 'licence.jpg', d.licencePhoto) : null,
        d.syllabusId || null,
        d.type === 'PILOT' ? !!d.newHire : false,
      ],
    ));
  } catch (err) {
    if (err.code === '23505') return { error: 'That staff account is already linked to another crew profile', status: 409 };
    throw err;
  }
  const member = serializeCrewMember(rows[0]);

  if (d.traineeId) {
    // Called from trainees.js POST / (new-hire-from-LOFT flow, see below) -
    // the trainee record already exists, so just link back to it rather
    // than creating a second one.
    await pool.query('UPDATE crew_members SET trainee_id = $1 WHERE id = $2', [d.traineeId, member.id]);
    member.traineeId = d.traineeId;
  } else if (d.newHire) {
    // Fire-and-forget-ish but awaited: a new hire needs a trainee LOFT
    // record too (ground school/phases/flights), separate from this crew
    // profile (which just tracks their ongoing recurrent currency). Linked
    // back via crew_members.trainee_id so withCurrency can tell this crew
    // member hasn't finished ground school yet, and hold off flagging them
    // overdue on EP/IPC/PC/Line Check before they've even started (see
    // hasIncompleteGroundSchool). Best effort - if this fails, the crew
    // member is still created; the admin can add the trainee record by
    // hand from the Trainees tab instead.
    try {
      const { rows: traineeRows } = await pool.query(
        `INSERT INTO trainees (first_name, last_name, type, role, fleet, phase) VALUES ($1, $2, $3, $4, $5, 1) RETURNING id`,
        [d.firstName, d.lastName, d.type, d.role, d.fleets[0]],
      );
      await pool.query('UPDATE crew_members SET trainee_id = $1 WHERE id = $2', [traineeRows[0].id, member.id]);
      member.traineeId = traineeRows[0].id;
    } catch (err) {
      // Swallow - the crew profile creation above already succeeded and
      // is the primary outcome of this request.
    }
  }

  await logAction({
    userId: req.user.id, action: 'CREATE', targetTable: 'crew_members', targetId: member.id,
    description: `Added crew member ${member.name}`,
  });
  return { member: await withCurrencyAndFiles(member) };
}

router.post('/', blockCaManager, async (req, res) => {
  const parsed = quickAddSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const result = await createCrewMemberRecord(parsed.data, req);
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.status(201).json(result.member);
});

// Bulk import from a spreadsheet (see frontend BulkImportCrew.jsx, which
// parses the .xlsx/.csv client-side and maps its columns onto this same
// shape) - one row at a time through the exact same creation path as the
// single "Quick add" form above, so validation never disagrees between the
// two. Deliberately doesn't support linking to an existing staff account or
// auto-creating a trainee record (userId/newHire/licencePhoto) - those are
// edge cases better handled one at a time; a spreadsheet import is for the
// common case of seeding many already-qualified crew at once. Partial
// success is the point - invalid rows are reported back, not one bad row
// failing the whole batch.
router.post('/bulk-import', blockCaManager, async (req, res) => {
  const rowsInput = Array.isArray(req.body.rows) ? req.body.rows : null;
  if (!rowsInput) return res.status(400).json({ error: 'rows must be an array' });
  if (rowsInput.length === 0) return res.status(400).json({ error: 'No rows to import' });
  if (rowsInput.length > 500) return res.status(400).json({ error: 'Maximum 500 rows per import - split into smaller batches' });

  const results = [];
  for (let i = 0; i < rowsInput.length; i++) {
    // +2 so this matches the spreadsheet row the operator would count by
    // eye (1-indexed, plus the header row).
    const rowNumber = i + 2;
    const rawRow = rowsInput[i] || {};
    const name = `${rawRow.firstName || ''} ${rawRow.lastName || ''}`.trim() || null;

    const parsed = quickAddSchema.safeParse(rawRow);
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors;
      const message = Object.entries(fieldErrors).map(([field, msgs]) => `${field}: ${msgs.join(', ')}`).join('; ') || 'Invalid row';
      results.push({ row: rowNumber, name, status: 'error', error: message });
      continue;
    }

    const result = await createCrewMemberRecord(parsed.data, req);
    if (result.error) {
      results.push({ row: rowNumber, name, status: 'error', error: result.error });
    } else {
      results.push({ row: rowNumber, name: result.member.name, status: 'created', id: result.member.id });
    }
  }

  const created = results.filter((r) => r.status === 'created').length;
  res.json({ created, failed: results.length - created, results });
});

// An empty date input arrives as '' - Postgres rejects that for a DATE
// column, so treat it as "clear the date" like null.
const plausibleDate = () => z.string().refine(isPlausibleDate, 'Invalid date').nullable().optional();
const optionalDate = plausibleDate().transform((v) => (v === '' ? null : v));

const updateSchema = z.object({
  firstName: z.string().min(1).optional(),
  lastName: z.string().min(1).optional(),
  role: z.enum(['CAPTAIN', 'FIRST_OFFICER', 'CABIN_ATTENDANT']).optional(),
  fleets: z.array(z.enum(FLEET_VALUES)).min(1).optional(),
  lineCheckAnchorDate: optionalDate,
  // Cabin Attendant equivalent of lineCheckAnchorDate above - was only ever
  // settable at crew creation (see the bulk-import INSERT) with no way to
  // add or correct it afterward. SETUP PHASE ONLY (see memory:
  // setup_phase_signature_assumption and CrewInfoEditor's own comment) - a
  // quick "just record the Check to Line date" alternative to filling out
  // the full Cabin Attendant Line Check form for crew who've only been
  // checked to line recently and have no recurrent check due yet. Remove
  // once the operator goes live.
  seedLineCheckDate: optionalDate,
  // seedPcDate/seedIpcDate/seedEpDate (like lineCheckAnchorDate) were only
  // ever settable at crew creation (see the bulk-import INSERT), with no way
  // to correct a wrong one afterward - unlike seedLineCheckDate above, these
  // are permanent fields (not a setup-phase-only feature), so a typo here is
  // a normal data-correction need, same as fixing a wrong date on any check.
  seedPcDate: optionalDate,
  seedIpcDate: optionalDate,
  seedEpDate: optionalDate,
  arn: z.string().min(1).optional(),
  // Links this crew profile to an existing staff account (see CREW_SELECT)
  // so name is read live from Staff instead of drifting out of sync.
  userId: z.string().uuid().nullable().optional(),
  // One-off manual backfill for staff already employed when this feature
  // shipped - going forward, licence photos are captured via the IPC form
  // instead (see checks.js PATCH /:id/licence-photo).
  licencePhoto: z.string().nullable().optional(),
  // Captain in Training assessments (SA 567/568) are only ever offered for
  // a pilot an admin has explicitly allocated to a Captain upgrade - see
  // CrewDetail.jsx's CurrencyFolder (citPrelim/citFinal tabs).
  captainInTraining: z.boolean().optional(),
  // See newHireGraceActive above - correctable after creation (e.g. a
  // trainee onboarded before this existed, or ticked by mistake), but only
  // by HOTC/HOFO/Flight Ops Admin specifically, per the operator's explicit
  // request (narrower than the rest of this route, which also allows
  // Alternate) - enforced below rather than in the schema itself.
  newHirePilot: z.boolean().optional(),
  // IPC/PC Spacing report (Planning tab) - a freeform forward-planning note
  // against this pilot's IPC/PC recurrency (e.g. "simulator slot booked with
  // 3rd party"), surfaced alongside their real due-date/compliance status
  // (see planning.js's GET /ipc-pc-spacing). Pilots only, but not worth
  // enforcing server-side - a stray value on a CA record is harmless since
  // nothing reads it outside that report, which only queries pilots.
  pcIpcOverrideComment: z.string().nullable().optional(),
});

const COLUMN_MAP = {
  firstName: 'first_name',
  lastName: 'last_name',
  role: 'role',
  fleets: 'fleets',
  lineCheckAnchorDate: 'line_check_anchor_date',
  seedLineCheckDate: 'seed_line_check_date',
  seedPcDate: 'seed_pc_date',
  seedIpcDate: 'seed_ipc_date',
  seedEpDate: 'seed_ep_date',
  arn: 'arn',
  userId: 'user_id',
  captainInTraining: 'captain_in_training',
  licencePhoto: 'licence_photo',
  newHirePilot: 'new_hire_pilot',
  pcIpcOverrideComment: 'pc_ipc_override_comment',
};
const CAST_MAP = { fleets: '::fleet[]' };
const NEW_HIRE_TOGGLE_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN'];

router.patch('/:id', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });
  if (!assertNotArchived(member, res)) return;

  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  if (parsed.data.newHirePilot !== undefined && !NEW_HIRE_TOGGLE_ROLES.includes(req.user.role)) {
    return res.status(403).json({ error: 'Only HOTC, HOFO and Flight Ops Admin can change the new hire flag' });
  }

  if (parsed.data.fleets) parsed.data.fleets = normaliseCrewFleets(member.type, parsed.data.fleets);
  const fleetError = fleetOrderError(member.type, parsed.data.fleets ?? member.fleets);
  if (fleetError) return res.status(400).json({ error: fleetError });

  if (parsed.data.licencePhoto) parsed.data.licencePhoto = await storeInline('licence-photos', 'licence.jpg', parsed.data.licencePhoto);
  const entries = Object.entries(parsed.data);
  if (entries.length === 0) return res.json(await withCurrencyAndFiles(member));

  const setClauses = entries.map(([key], i) => `${COLUMN_MAP[key]} = $${i + 1}${CAST_MAP[key] || ''}`);
  const values = entries.map(([, value]) => value);
  values.push(req.params.id);

  try {
    await pool.query(
      `UPDATE crew_members SET ${setClauses.join(', ')} WHERE id = $${values.length}`,
      values,
    );
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'That staff account is already linked to another crew profile' });
    throw err;
  }
  await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'crew_members', targetId: member.id });
  // Re-fetch through the same join CREW_SELECT uses, rather than trusting
  // the UPDATE's own RETURNING row - a linked member's name/fleets only
  // come back correctly once joined against the newly-linked user.
  res.json(await withCurrencyAndFiles(await findCrewMember(req.params.id)));
});

// Files filed on a crew profile are PDFs or photos only, and within the size the
// upload limit allows (the same rule staff documents already follow) - the file
// type is read from the upload itself, so anything labelled otherwise is refused.
const DOCUMENT_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
const MAX_DOCUMENT_DATA_CHARS = 14000000; // roughly a 10 MB file once base64-encoded
function documentFileError(fileData) {
  const match = /^data:([a-z0-9/+.-]+);base64,/i.exec(fileData || '');
  const type = match ? match[1].toLowerCase() : null;
  if (!type || !DOCUMENT_FILE_TYPES.includes(type)) return 'Only PDF, JPEG or PNG files can be filed here';
  if (fileData.length > MAX_DOCUMENT_DATA_CHARS) return 'That file is too large - the limit is about 10 MB';
  return null;
}

const medicalDocumentSchema = z.object({
  fileName: z.string().min(1),
  fileData: z.string().min(1),
});

// Current medical certificate PDF, kept on the crew profile itself (Medical
// tab) rather than the general Documents list - a single slot, replaced
// (not accumulated) each time a new certificate is issued. Whatever was
// there before gets filed into crew_documents (archived) first, so it stays
// findable later under this crew member's name via the Archive page's
// searchable Documents tab, per the operator's explicit request, instead of
// being silently overwritten and lost.
router.post('/:id/medical-document', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });
  if (!assertNotArchived(member, res)) return;

  const parsed = medicalDocumentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const medicalFileError = documentFileError(parsed.data.fileData);
  if (medicalFileError) return res.status(400).json({ error: medicalFileError });

  const { rows: currentRows } = await pool.query(
    'SELECT medical_document, medical_document_file_name FROM crew_members WHERE id = $1',
    [member.id],
  );
  const current = currentRows[0];
  if (current?.medical_document) {
    // When the old certificate is already in S3 the archived copy simply points
    // at the same object; otherwise it is stored now, as before.
    const superseded = isPointer(current.medical_document)
      ? { storageKey: pointerKey(current.medical_document), fileData: null }
      : await saveFile(`crew-documents/${member.id}`, current.medical_document_file_name || 'medical.pdf', current.medical_document);
    await pool.query(
      `INSERT INTO crew_documents (crew_member_id, name, file_name, file_data, storage_key, uploaded_by_name, archived, archived_at)
       VALUES ($1, 'Medical Certificate (superseded)', $2, $3, $4, $5, true, now())`,
      [member.id, current.medical_document_file_name || 'medical.pdf', superseded.fileData, superseded.storageKey, req.user.name],
    );
  }

  await pool.query(
    'UPDATE crew_members SET medical_document = $1, medical_document_file_name = $2 WHERE id = $3',
    [await storeInline('medical-certificates', parsed.data.fileName, parsed.data.fileData), parsed.data.fileName, member.id],
  );
  // A new certificate means the medical has been dealt with, so any planned
  // date for it no longer applies.
  await pool.query(
    `UPDATE crew_competencies SET planned_date = NULL
     WHERE crew_member_id = $1 AND planned_date IS NOT NULL
       AND competency_type_id IN (SELECT id FROM competency_types WHERE name = 'Medical')`,
    [member.id],
  );
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'crew_members', targetId: member.id,
    description: `Uploaded medical certificate for ${member.name}`,
  });
  res.json(await withCurrencyAndFiles(await findCrewMember(req.params.id)));
});

// Mirrors frontend/src/pages/CrewDetail.jsx's OVERDUE_REASONS - a fixed
// dropdown rather than free text, per the operator's explicit request.
const OVERDUE_REASONS = ['In LOFT', 'Sick Leave', 'Personal Leave', 'Failed Check'];
const plannedCheckSchema = z.object({
  plannedDate: plausibleDate(),
  assignedTo: z.string().uuid().nullable().optional(),
  reason: z.enum(OVERDUE_REASONS).nullable().optional(),
  rostered: z.boolean().optional(),
});

router.put('/:id/planned-checks/:checkKey', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });
  if (!assertNotArchived(member, res)) return;
  if (!PLANNED_CHECK_KEYS.includes(req.params.checkKey)) return res.status(400).json({ error: 'Invalid check' });

  const parsed = plannedCheckSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  // Distinguish "not sent, leave as-is" from an explicit null (clear it) for
  // each field - mirrors checks.js/ctl.js's own assignee-patch handling.
  // plannedDate and reason can now be set independently of each other (a
  // typed reason a check is overdue doesn't require a date to already be
  // booked in), so a row can exist with either, both, or (once both are
  // cleared) neither.
  const hasPlannedDate = Object.prototype.hasOwnProperty.call(req.body, 'plannedDate');
  const hasAssignedTo = Object.prototype.hasOwnProperty.call(req.body, 'assignedTo');
  const hasReason = Object.prototype.hasOwnProperty.call(req.body, 'reason');
  const hasRostered = Object.prototype.hasOwnProperty.call(req.body, 'rostered');

  // A line check cannot be booked until Refresher Training is completed.
  if (req.params.checkKey === 'lineCheck' && ((hasPlannedDate && parsed.data.plannedDate) || (hasRostered && parsed.data.rostered))) {
    const blocked = await refresherBlocksLineCheck(member.id);
    if (blocked) return res.status(400).json({ error: blocked });
  }

  // Emergency Procedures, wet drills, Smoke & Fire and F100 Slide can only be
  // planned against staff holding the CASA 121.010 approval.
  if (EP_PLANNED_CHECK_KEYS.includes(req.params.checkKey) && hasAssignedTo && parsed.data.assignedTo) {
    const assigneeError = await epAssigneeError(parsed.data.assignedTo);
    if (assigneeError) return res.status(400).json({ error: assigneeError });
  }

  const { rows: existingRows } = await pool.query(
    'SELECT planned_date, reason, rostered FROM crew_planned_checks WHERE crew_member_id = $1 AND check_key = $2',
    [member.id, req.params.checkKey],
  );
  const existing = existingRows[0];
  const finalPlannedDate = hasPlannedDate ? (parsed.data.plannedDate || null) : (existing?.planned_date || null);
  const finalReason = hasReason ? (parsed.data.reason || null) : (existing?.reason || null);
  // A newly-saved planned date invalidates any earlier "rostered"
  // confirmation - that confirmation was for the old date, and this route
  // only ever sees a genuine plannedDate change (the frontend's date input
  // only calls this when the value actually changed), so it's never falsely
  // cleared by a same-value resave.
  const finalRostered = hasRostered ? !!parsed.data.rostered : (hasPlannedDate ? false : !!existing?.rostered);
  if (finalRostered && !finalPlannedDate) return res.status(400).json({ error: 'Set a planned date before marking this rostered' });

  if (!finalPlannedDate && !finalReason) {
    await pool.query('DELETE FROM crew_planned_checks WHERE crew_member_id = $1 AND check_key = $2', [member.id, req.params.checkKey]);
  } else {
    const assignee = hasAssignedTo
      ? await resolveAssignee(parsed.data.assignedTo)
      : { assignedToName: null, assignedToArn: null, assignedToRole: null };
    await pool.query(
      `INSERT INTO crew_planned_checks (crew_member_id, check_key, planned_date, assigned_to, assigned_to_name, assigned_to_arn, assigned_to_role, reason, rostered)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $9, $10)
       ON CONFLICT (crew_member_id, check_key) DO UPDATE SET
         planned_date = $3,
         assigned_to = CASE WHEN $8 THEN $4::uuid ELSE crew_planned_checks.assigned_to END,
         assigned_to_name = CASE WHEN $8 THEN $5 ELSE crew_planned_checks.assigned_to_name END,
         assigned_to_arn = CASE WHEN $8 THEN $6 ELSE crew_planned_checks.assigned_to_arn END,
         assigned_to_role = CASE WHEN $8 THEN $7 ELSE crew_planned_checks.assigned_to_role END,
         reason = $9,
         rostered = $10`,
      [
        member.id, req.params.checkKey, finalPlannedDate,
        hasAssignedTo ? (parsed.data.assignedTo || null) : null,
        assignee.assignedToName, assignee.assignedToArn, assignee.assignedToRole,
        hasAssignedTo,
        finalReason,
        finalRostered,
      ],
    );
  }
  await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'crew_planned_checks', targetId: member.id });
  res.json(await withCurrencyAndFiles(member));
});

// Turns a planned check into the real thing, once both a planned date and
// an assigned examiner/instructor/check pilot are in place - the Planning
// tab only shows this button once both are set (see Planning.jsx). Deletes
// the planned-check row afterwards, so the Planning tab row disappears now
// that it's a real, in-progress check instead of just a plan.
router.post('/:id/planned-checks/:checkKey/create-check', blockCaManager, async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (!assertNotArchived(member, res)) return;
  if (!PLANNED_CHECK_KEYS.includes(req.params.checkKey)) return res.status(400).json({ error: 'Invalid check' });

  const { rows: plannedRows } = await pool.query(
    'SELECT * FROM crew_planned_checks WHERE crew_member_id = $1 AND check_key = $2',
    [member.id, req.params.checkKey],
  );
  if (plannedRows.length === 0) return res.status(404).json({ error: 'Nothing planned for this check' });
  const planned = rowToCamel(plannedRows[0]);
  if (!planned.plannedDate || !planned.assignedTo) {
    return res.status(400).json({ error: 'A planned date and an assigned examiner are both required' });
  }
  if (req.params.checkKey === 'lineCheck') {
    const blocked = await refresherBlocksLineCheck(member.id);
    if (blocked) return res.status(400).json({ error: blocked });
  }
  if (EP_PLANNED_CHECK_KEYS.includes(req.params.checkKey)) {
    const assigneeError = await epAssigneeError(planned.assignedTo);
    if (assigneeError) return res.status(400).json({ error: `${assigneeError} - reassign this plan first` });
  }
  // Closes the same loophole the Planning tab's button gating exists to
  // close (see Planning.jsx PlannedChecksSection) - enforced here too so a
  // check form can never be created from a plan nobody has actually
  // confirmed is on the roster, even via a direct API call.
  if (!planned.rostered) {
    return res.status(400).json({ error: 'Confirm this check is rostered before creating the check form' });
  }

  const { checkType, variant, fleet: keyFleet } = CHECK_KEY_TO_CHECK_TYPE[req.params.checkKey](member.type);
  // A per-aircraft key (cabin attendant Dash 8 / Fokker 100 line check) fixes
  // the aircraft; otherwise it's only known for a single-fleet crew member.
  const singleFleet = keyFleet || (member.fleets?.length === 1 ? member.fleets[0] : undefined);
  // planned_date comes back from Postgres as a Date object - normalize to a
  // plain YYYY-MM-DD before it lands in details.date, which check forms
  // display as-is with no further formatting.
  const dateOnly = new Date(planned.plannedDate).toISOString().slice(0, 10);
  const assessorDetails = assessorDetailsFor(checkType, planned.assignedTo, {
    assignedToName: planned.assignedToName, assignedToArn: planned.assignedToArn,
  });

  const check = await createCheckRecord({
    crewMemberId: member.id,
    checkType,
    fleet: singleFleet,
    appliesTo: member.type,
    assignedTo: planned.assignedTo,
    details: {
      name: member.name,
      role: member.role,
      arn: member.arn,
      date: dateOnly,
      actype: singleFleet ? FLEET_TO_AIRCRAFT_TYPE[singleFleet] : undefined,
      // EP forms also carry a Theory/Metro/Dash8/Fokker 100 type selection
      // (EpChecks.jsx EP_TYPES) - left empty here it showed "No type
      // selected" on a form created from the Planning tab.
      ...(checkType === 'EMERGENCY_PROCEDURES' && singleFleet ? { types: [EP_TYPE_FOR_FLEET[singleFleet]] } : {}),
      // Carries the candidate's own name/ARN into the Applicant section
      // (RECURRENT_SIMULATOR/PC/IPC) the same way ProficiencyChecks.jsx's
      // own create form already does - otherwise a check created from the
      // Planning tab left these blank.
      ...(checkType === 'RECURRENT_SIMULATOR' ? { applicantName: member.name, applicantArn: member.arn } : {}),
      ...(variant ? { variant } : {}),
      ...assessorDetails,
    },
  });
  await pool.query('DELETE FROM crew_planned_checks WHERE crew_member_id = $1 AND check_key = $2', [member.id, req.params.checkKey]);
  await logAction({ userId: req.user.id, action: 'CREATE', targetTable: 'checks', targetId: check.id });
  res.status(201).json(check);
});

router.post('/:id/archive', blockCaManager, async (req, res) => {
  const { rows } = await pool.query(
    'UPDATE crew_members SET archived = true, archived_at = now() WHERE id = $1 RETURNING *',
    [req.params.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'ARCHIVE', targetTable: 'crew_members', targetId: req.params.id,
    description: `Archived crew member ${rows[0].first_name} ${rows[0].last_name}`,
  });
  // CrewDetail.jsx reads member.urgentItems/.allItems unconditionally - has
  // to go through withCurrency like GET /:id does, or the page blanks with
  // an uncaught render error the moment this response lands.
  res.json(await withCurrencyAndFiles(await findCrewMember(req.params.id)));
});

router.post('/:id/unarchive', blockCaManager, async (req, res) => {
  const { rows } = await pool.query(
    'UPDATE crew_members SET archived = false, archived_at = null WHERE id = $1 RETURNING *',
    [req.params.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({ userId: req.user.id, action: 'UNARCHIVE', targetTable: 'crew_members', targetId: req.params.id });
  res.json(await withCurrencyAndFiles(await findCrewMember(req.params.id)));
});

const RETENTION_YEARS = 4;

// Permanent deletion is only ever offered once a record has been archived
// for the full retention period the operator is required to keep it for
// (4 years after leaving the company) - see findCrewMember/ArchiveButton on
// CrewDetail.jsx for the matching frontend gate. checks.crew_member_id is
// ON DELETE SET NULL (history survives, just unlinked - see
// checkSubjectName/crew_member_name snapshot in checks.js); crew_competencies/
// crew_planned_checks/crew_clearances CASCADE since they're just this
// person's current-state tracking, not a record worth keeping once they're
// gone for good.
router.delete('/:id', blockCaManager, async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (!member.archived || !member.archivedAt) {
    return res.status(403).json({ error: 'Only archived records can be deleted' });
  }
  const retainUntil = new Date(member.archivedAt);
  retainUntil.setFullYear(retainUntil.getFullYear() + RETENTION_YEARS);
  if (retainUntil > new Date()) {
    return res.status(403).json({ error: `This record must be retained until ${retainUntil.toISOString().slice(0, 10)} (4 years after archiving)` });
  }

  await pool.query('DELETE FROM crew_members WHERE id = $1', [member.id]);
  await logAction({
    userId: req.user.id, action: 'DELETE', targetTable: 'crew_members', targetId: member.id,
    description: `Permanently deleted crew record for ${member.name} (retention period expired)`,
  });
  res.status(204).send();
});

// Every active competency type (managed on the Syllabus tab - see
// competency-types.js) is required for every crew member, so this always
// returns one row per active type rather than needing them added one at a
// time - dates just get filled in against whichever ones apply.
router.get('/:id/competencies', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });

  // The catalog-driven types (one row per active type, LEFT JOINed so it
  // shows even with no dates yet) plus any ad-hoc crew_competencies rows
  // that were never linked to a catalog type - the only one of those today
  // is "Right Hand Seat" (checks.js's revalidateRhsCompetency), which is
  // deliberately NOT a catalog type (a catalog type applies to every crew
  // member automatically - RHS only applies to whichever Training
  // Captains/Examiners happen to have sat "Other Seat" on an IPC/PC) - it
  // was being tracked correctly in the database this whole time but was
  // silently invisible here, since this query only ever looked at
  // competency_types rows. Sorted to the end (sort_order 9999) rather than
  // interleaved with the real catalog order.
  const { rows } = await pool.query(
    // reason must come back with the row: the screen sends the whole row again
    // on every save, so a field left out here is saved back as blank.
    `SELECT * FROM (
       SELECT ct.sort_order, ct.created_at, ct.id AS competency_type_id, NULL::uuid AS id, ct.name, cc.completed_date, cc.due_date, cc.planned_date, COALESCE(cc.na, false) AS na, COALESCE(cc.course_sent, false) AS course_sent, cc.reason, cc.calculated_due_date, cc.due_override_reason
       FROM competency_types ct
       LEFT JOIN crew_competencies cc ON cc.competency_type_id = ct.id AND cc.crew_member_id = $1
       WHERE ct.archived = false AND (ct.applies_to IS NULL OR ct.applies_to = $2)
         AND (ct.fleets IS NULL OR ct.fleets && $3::fleet[])
         AND (ct.staff_roles IS NULL OR EXISTS (
           SELECT 1 FROM crew_members cm JOIN users u ON u.id = cm.user_id WHERE cm.id = $1 AND u.role = ANY(ct.staff_roles)
         ))
       UNION ALL
       SELECT 9999 AS sort_order, cc.created_at, NULL::uuid AS competency_type_id, cc.id, cc.name, cc.completed_date, cc.due_date, cc.planned_date, COALESCE(cc.na, false) AS na, false AS course_sent, cc.reason, cc.calculated_due_date, cc.due_override_reason
       FROM crew_competencies cc
       WHERE cc.crew_member_id = $1 AND cc.competency_type_id IS NULL AND cc.archived = false
     ) combined
     ORDER BY sort_order ASC, created_at ASC`,
    [member.id, member.type, member.fleets],
  );
  // Refresher Training's default due date rides on the pilot Line Check's
  // own due date (see withRefresherDefaultDue above) - compute it the same
  // way withCurrency does, rather than duplicating currency's whole shape
  // here.
  let lineCheckDueDate = null;
  if (member.type === 'PILOT') {
    const [lineCheckCount, lastLineCheckChk] = await Promise.all([
      completedPilotLineCheckCount(member.id, member.lineCheckAnchorDate),
      lastCompletedCheck(member.id, 'PILOT_LINE_CHECK'),
    ]);
    lineCheckDueDate = pilotLineCheckNextDue(member.lineCheckAnchorDate, lineCheckCount, lastLineCheckChk);
  }
  res.json(rows.map(rowToCamel).map((c) => ({ ...c, dueDate: withRefresherDefaultDue(member, c.name, c.dueDate, lineCheckDueDate) })));
});

const competencyDatesSchema = z.object({
  completedDate: plausibleDate(),
  dueDate: plausibleDate(),
  plannedDate: plausibleDate(),
  // Scoped in the frontend to just First Aid/CPR Training (see
  // CrewDetail.jsx) - not every crew member is required to hold every
  // competency.
  na: z.boolean().optional(),
  courseSent: z.boolean().optional(),
  // Same fixed-choice "why is this expired" note as the four recurrent
  // checks (crew_planned_checks.reason) - per the operator's explicit
  // request, for the same compliance-record reason. Not locked behind the
  // once-saved HOTC/HOFO rule below, same as a recurrent check's own reason
  // isn't gated by anything beyond this whole page already being admin-only.
  reason: z.enum(OVERDUE_REASONS).nullable().optional(),
});

// A pilot's next line check as a calendar day, or null. anchorDate is their
// Check to Line date ('YYYY-MM-DD' or null).
async function lineCheckDueDay(crewMemberId, anchorDate) {
  const anchor = anchorDate ? new Date(anchorDate) : null;
  const [count, last] = await Promise.all([
    completedPilotLineCheckCount(crewMemberId, anchor),
    lastCompletedCheck(crewMemberId, 'PILOT_LINE_CHECK'),
  ]);
  const due = pilotLineCheckNextDue(anchor, count, last);
  return due ? localDateString(new Date(due)) : null;
}

// Upserts this crew member's dates for one competency type - there's no
// separate "add" step since every active type already shows up (with
// blank dates) via GET above.
router.put('/:id/competencies/:competencyTypeId', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });
  if (!assertNotArchived(member, res)) return;

  const parsed = competencyDatesSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { completedDate, dueDate, plannedDate, na, courseSent, reason } = parsed.data;

  // Once any date has been saved for this competency, only HOTC/HOFO can
  // change it - everyone else is locked out from here on (mirrors the
  // frontend's disabled date inputs, but enforced server-side too since a
  // disabled input alone doesn't stop a direct API call). Refresher
  // Training is the one exception - Flight Ops Admin also administers
  // that course's completions (see PilotLineCheck.jsx's Refresher Training
  // row), so they get the same unlock for this competency only.
  const { rows: existingRows } = await pool.query(
    `SELECT cc.completed_date, cc.due_date, cc.planned_date, ct.name,
            to_char(cc.completed_date, 'YYYY-MM-DD') AS completed_date_key,
            to_char(cc.due_date, 'YYYY-MM-DD') AS due_date_key,
            to_char(cc.planned_date, 'YYYY-MM-DD') AS planned_date_key
     FROM competency_types ct
     LEFT JOIN crew_competencies cc ON cc.competency_type_id = ct.id AND cc.crew_member_id = $1
     WHERE ct.id = $2`,
    [member.id, req.params.competencyTypeId],
  );
  const existing = existingRows[0];
  const hasSavedDates = existing && (existing.completed_date || existing.due_date || existing.planned_date);
  const changingDates = Object.prototype.hasOwnProperty.call(req.body, 'completedDate')
    || Object.prototype.hasOwnProperty.call(req.body, 'dueDate')
    || Object.prototype.hasOwnProperty.call(req.body, 'plannedDate');
  const allowedRoles = existing?.name === 'Refresher Training' ? ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN'] : ['HOTC', 'HOFO'];
  if (hasSavedDates && changingDates && !allowedRoles.includes(req.user.role)) {
    return res.status(403).json({ error: `Only ${allowedRoles.map((r) => (r === 'FLIGHT_OPS_ADMIN' ? 'Flight Ops Admin' : r)).join(', ')} can change a competency date once it has been saved` });
  }

  // A renewed medical makes its planned date redundant (the plan was to get
  // the medical done), so once the completed or expiry date changes the
  // planned date is cleared - unless this same save deliberately sets a new
  // planned date. The screen sends the whole row back each time, so "changed"
  // is judged against what is stored. (Uploading a new certificate clears it
  // too - see POST /:id/medical-document.)
  const dayOf = (v) => (v ? String(v).slice(0, 10) : null);
  const stored = existing || {};
  // A completed date in the future would make the item read as current. Only a
  // date being changed is refused, so an old future-dated entry can still have
  // its other fields (planned date, reason) edited until someone corrects it.
  if (completedDate && dayOf(completedDate) !== dayOf(stored.completed_date_key) && isFutureDate(dayOf(completedDate))) {
    return res.status(400).json({ error: 'The completed date is in the future - check the date (and year) entered' });
  }
  let plannedToSave = plannedDate || null;
  if (existing?.name === 'Medical') {
    const medicalRenewed = dayOf(completedDate) !== dayOf(stored.completed_date_key) || dayOf(dueDate) !== dayOf(stored.due_date_key);
    const plannedDeliberatelyChanged = dayOf(plannedDate) !== dayOf(stored.planned_date_key);
    if (medicalRenewed && !plannedDeliberatelyChanged) plannedToSave = null;
  }

  const { rows } = await pool.query(
    `INSERT INTO crew_competencies (crew_member_id, competency_type_id, completed_date, due_date, planned_date, na, course_sent, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (crew_member_id, competency_type_id)
     DO UPDATE SET completed_date = $3, due_date = $4, planned_date = $5, na = $6, course_sent = $7, reason = $8,
       -- An expiry date edited by hand is no longer the confirmed calculation.
       calculated_due_date = CASE WHEN crew_competencies.due_date IS DISTINCT FROM $4::date THEN NULL ELSE crew_competencies.calculated_due_date END,
       due_override_reason = CASE WHEN crew_competencies.due_date IS DISTINCT FROM $4::date THEN NULL ELSE crew_competencies.due_override_reason END
     RETURNING *`,
    [member.id, req.params.competencyTypeId, completedDate || null, dueDate || null, plannedToSave, na || false, courseSent || false, reason || null],
  );
  await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'crew_competencies', targetId: rows[0].id });
  res.json(rowToCamel(rows[0]));
});

// Bulk import of crew competency dates from a spreadsheet (see
// frontend/src/pages/BulkImportCompetencies.jsx) - the counterpart to
// Currency Overview's own CSV export. Matches each row to a crew member (by
// ARN, falling back to name), then either an existing competency type (by
// name - applies to every eligible crew member) or, failing that, an
// existing one-off/ad-hoc competency already on that specific crew
// member's own Competencies tab (by name, scoped to that one person - see
// the ad-hoc competency routes below). Either way this only ever updates
// an existing row's dates - it never creates a brand new one-off
// competency from a row that matches nothing, the same way it never
// creates a new competency type, so a typo'd name fails loudly instead of
// silently filing a garbage one-off entry. A row naming one of the
// recurrent checks (EP/IPC/PC/Line Check/Life Jacket/Smoke & Fire/F100
// Slide - not crew_competencies-backed at all, see CURRENCY_LABELS) is
// reported as skipped rather than a confusing failure, since re-importing
// Currency Overview's own export unmodified will always include those.
// Gated to ADMIN_ROLES (not just blockCaManager) since updating a one-off
// competency requires that everywhere else in this app (see the ad-hoc
// PUT route below) - broader access here would be a backdoor around that.
const NON_COMPETENCY_LABELS = new Set([
  'emergency procedures', 'ipc', 'proficiency check', 'line check',
  'life jacket training', 'smoke & fire training', 'f100 slide training',
]);

router.post('/competencies/bulk-import', requireRole(...ADMIN_ROLES), async (req, res) => {
  const rowsInput = Array.isArray(req.body.rows) ? req.body.rows : null;
  if (!rowsInput) return res.status(400).json({ error: 'rows must be an array' });
  if (rowsInput.length === 0) return res.status(400).json({ error: 'No rows to import' });
  if (rowsInput.length > 1000) return res.status(400).json({ error: 'Maximum 1000 rows per import - split into smaller batches' });

  const [{ rows: memberRows }, { rows: typeRows }, { rows: adHocRows }] = await Promise.all([
    pool.query(`${CREW_SELECT} WHERE crew_members.archived = false`),
    pool.query('SELECT id, name FROM competency_types'),
    pool.query('SELECT id, crew_member_id, name FROM crew_competencies WHERE competency_type_id IS NULL'),
  ]);
  const members = memberRows.map(serializeCrewMember);
  const memberByArn = new Map(members.filter((m) => m.arn).map((m) => [m.arn.trim().toLowerCase(), m]));
  const memberByName = new Map(members.map((m) => [m.name.trim().toLowerCase(), m]));
  const typeByName = new Map(typeRows.map((t) => [t.name.trim().toLowerCase(), t]));
  // Keyed by crew member + name, not name alone - a one-off competency is
  // only ever scoped to the single person it was created for, unlike a
  // catalog type, so the same name could legitimately exist for two
  // different crew members as two unrelated rows.
  const adHocByMemberAndName = new Map(adHocRows.map((a) => [`${a.crew_member_id}::${a.name.trim().toLowerCase()}`, a]));

  const results = [];
  for (let i = 0; i < rowsInput.length; i++) {
    // +2 so this matches the spreadsheet row the operator would count by
    // eye (1-indexed, plus the header row).
    const rowNumber = i + 2;
    const r = rowsInput[i] || {};
    const arnKey = (r.arn || '').trim().toLowerCase();
    const nameKey = (r.crewMemberName || '').trim().toLowerCase();
    const member = (arnKey && memberByArn.get(arnKey)) || memberByName.get(nameKey);
    const competencyName = (r.competencyName || '').trim();

    if (!member) {
      results.push({ row: rowNumber, name: r.crewMemberName || r.arn || null, status: 'error', error: 'No matching crew member found (checked ARN, then name)' });
      continue;
    }

    const type = typeByName.get(competencyName.toLowerCase());
    const adHoc = !type && adHocByMemberAndName.get(`${member.id}::${competencyName.toLowerCase()}`);

    if (!type && !adHoc) {
      if (NON_COMPETENCY_LABELS.has(competencyName.toLowerCase())) {
        results.push({ row: rowNumber, name: member.name, competency: competencyName, status: 'skipped', error: 'Not a competency (recurrent check) - not handled by this import' });
      } else {
        results.push({ row: rowNumber, name: member.name, competency: competencyName, status: 'error', error: `No competency named "${competencyName}" found for ${member.name} (checked catalog types and their own one-off competencies) - check spelling, or add it on the Syllabus tab (catalog) or their own Competencies tab (one-off) first` });
      }
      continue;
    }
    if (!r.completedDate && !r.dueDate) {
      results.push({ row: rowNumber, name: member.name, competency: type ? type.name : adHoc.name, status: 'skipped', error: 'No completed or due date given' });
      continue;
    }

    if (type) {
      // Mirrors the single-row PUT's own HOTC/HOFO-only-once-saved rule
      // (see PUT /:id/competencies/:competencyTypeId above) - doesn't
      // touch na/plannedDate/courseSent at all (unlike that route), since
      // this import has no column for them and shouldn't silently reset
      // them.
      const { rows: existingRows } = await pool.query(
        'SELECT completed_date, due_date, planned_date FROM crew_competencies WHERE crew_member_id = $1 AND competency_type_id = $2',
        [member.id, type.id],
      );
      const existing = existingRows[0];
      const hasSavedDates = existing && (existing.completed_date || existing.due_date || existing.planned_date);
      const allowedRoles = type.name === 'Refresher Training' ? ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN'] : ['HOTC', 'HOFO'];
      if (hasSavedDates && !allowedRoles.includes(req.user.role)) {
        results.push({ row: rowNumber, name: member.name, competency: type.name, status: 'error', error: `Only ${allowedRoles.join(', ')} can change a competency date once it has been saved` });
        continue;
      }

      await pool.query(
        `INSERT INTO crew_competencies (crew_member_id, competency_type_id, completed_date, due_date)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (crew_member_id, competency_type_id)
         DO UPDATE SET completed_date = $3, due_date = $4,
           planned_date = CASE
             WHEN $5::boolean AND (crew_competencies.completed_date IS DISTINCT FROM $3::date OR crew_competencies.due_date IS DISTINCT FROM $4::date)
             THEN NULL ELSE crew_competencies.planned_date END`,
        // A renewed medical clears its planned date, as on the Medical tab.
        [member.id, type.id, r.completedDate || null, r.dueDate || null, type.name === 'Medical'],
      );
      results.push({ row: rowNumber, name: member.name, competency: type.name, status: 'imported' });
    } else {
      // One-off competencies have no once-saved lock of their own (see the
      // ad-hoc PUT route below) - ADMIN_ROLES-only is already enforced for
      // this whole endpoint above, so no further per-row permission check
      // is needed here. Only touches completed_date/due_date, not
      // name/planned_date, so it can't accidentally rename the row or
      // clobber a planned date this import has no column for.
      await pool.query(
        'UPDATE crew_competencies SET completed_date = $1, due_date = $2 WHERE id = $3',
        [r.completedDate || null, r.dueDate || null, adHoc.id],
      );
      results.push({ row: rowNumber, name: member.name, competency: adHoc.name, status: 'imported' });
    }
  }

  const imported = results.filter((r2) => r2.status === 'imported').length;
  const skipped = results.filter((r2) => r2.status === 'skipped').length;
  const failed = results.filter((r2) => r2.status === 'error').length;
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'crew_competencies',
    description: `Bulk-imported ${imported} competency date(s)`,
  });
  res.json({ imported, skipped, failed, results });
});

// One-off competencies assigned to a single crew member rather than every
// crew member on the catalog - per the operator's explicit request, for a
// requirement that only applies to specific chosen pilots/cabin attendants
// rather than the whole fleet/role a real competency_types entry would
// reach. Lives in the same crew_competencies table as catalog rows, just
// with competency_type_id left NULL (the same shape "Right Hand Seat" -
// checks.js's revalidateRhsCompetency - has always used, just without a
// UI to create/edit one by hand until now). Scoped to admins only, same as
// every other write on a crew member's record.
const adHocCompetencySchema = z.object({
  name: z.string().min(1),
  completedDate: plausibleDate(),
  dueDate: plausibleDate(),
  plannedDate: plausibleDate(),
  reason: z.enum(OVERDUE_REASONS).nullable().optional(),
});

router.post('/:id/competencies/ad-hoc', requireRole(...ADMIN_ROLES), async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (!assertNotArchived(member, res)) return;

  const parsed = adHocCompetencySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const d = parsed.data;
  if (d.completedDate && isFutureDate(String(d.completedDate).slice(0, 10))) {
    return res.status(400).json({ error: 'The completed date is in the future - check the date (and year) entered' });
  }

  const { rows } = await pool.query(
    `INSERT INTO crew_competencies (crew_member_id, name, completed_date, due_date, planned_date, reason)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [member.id, d.name, d.completedDate || null, d.dueDate || null, d.plannedDate || null, d.reason || null],
  );
  await logAction({
    userId: req.user.id, action: 'CREATE', targetTable: 'crew_competencies', targetId: rows[0].id,
    description: `Added one-off competency "${d.name}" for ${member.name}`,
  });
  res.status(201).json(rowToCamel(rows[0]));
});

router.put('/:id/competencies/ad-hoc/:competencyId', requireRole(...ADMIN_ROLES), async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (!assertNotArchived(member, res)) return;

  const parsed = adHocCompetencySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const d = parsed.data;
  if (d.completedDate) {
    const { rows: stored } = await pool.query(
      `SELECT to_char(completed_date, 'YYYY-MM-DD') AS completed_key FROM crew_competencies WHERE id = $1 AND crew_member_id = $2`,
      [req.params.competencyId, member.id],
    );
    const day = String(d.completedDate).slice(0, 10);
    if (day !== stored[0]?.completed_key && isFutureDate(day)) {
      return res.status(400).json({ error: 'The completed date is in the future - check the date (and year) entered' });
    }
  }

  const { rows } = await pool.query(
    `UPDATE crew_competencies SET name = $1, completed_date = $2, due_date = $3, planned_date = $4, reason = $5
     WHERE id = $6 AND crew_member_id = $7 AND competency_type_id IS NULL RETURNING *`,
    [d.name, d.completedDate || null, d.dueDate || null, d.plannedDate || null, d.reason || null, req.params.competencyId, member.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'crew_competencies', targetId: rows[0].id,
    description: `Updated one-off competency "${rows[0].name}" for ${member.name}`,
  });
  res.json(rowToCamel(rows[0]));
});

// Deletes an ad-hoc crew_competencies row. Catalog-linked rows are never
// deleted this way - clearing their dates through the PUT route above is
// how those get reset, since every crew member is always supposed to have
// exactly one row per active type. Scoped to admins only, same as every
// other destructive action on a crew member's record.
router.delete('/:id/competencies/ad-hoc/:competencyId', requireRole(...ADMIN_ROLES), async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });

  const { rows } = await pool.query(
    'DELETE FROM crew_competencies WHERE id = $1 AND crew_member_id = $2 AND competency_type_id IS NULL RETURNING name',
    [req.params.competencyId, member.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'DELETE', targetTable: 'crew_competencies', targetId: req.params.competencyId,
    description: `Removed "${rows[0].name}" from ${member.name}`,
  });
  res.status(204).end();
});

// Scanned documents (certificates, licences, contracts, whatever paperwork
// the operator needs on file - renamed from "Certificates" per the
// operator's explicit request, broader than certifications alone) - a
// crew member can hold several, each imported as a PDF scan and viewable
// again later. Purely a filed record of evidence - no expiry date/status
// tracking of its own (that was removed per the operator's explicit
// request, once one-off competencies could be assigned to a crew member
// directly; a document just proves a competency was completed, the
// competency itself is what carries the due date - see the ad-hoc
// competency routes above). List response omits file_data (kept
// lightweight, same reasoning as excluding licencePhoto from the roster
// list above) - the full PDF is only fetched when a specific document is
// actually opened.
router.get('/:id/documents', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });

  const { rows } = await pool.query(
    `SELECT id, name, file_name, archived, archived_at, uploaded_by_name, created_at FROM crew_documents
     WHERE crew_member_id = $1 AND archived = $2 ORDER BY created_at DESC`,
    [member.id, req.query.archived === 'true'],
  );
  res.json(rows.map(rowToCamel));
});

router.get('/:id/documents/:documentId', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });

  const { rows } = await pool.query(
    'SELECT * FROM crew_documents WHERE id = $1 AND crew_member_id = $2',
    [req.params.documentId, member.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  // fileData comes from S3 when the document was stored there, else the database.
  const { storageKey, ...doc } = rowToCamel(rows[0]);
  res.json({ ...doc, fileData: await loadFileData(rows[0]) });
});

const documentSchema = z.object({
  name: z.string().min(1),
  fileName: z.string().min(1),
  fileData: z.string().min(1),
});

router.post('/:id/documents', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });
  if (!assertNotArchived(member, res)) return;

  const parsed = documentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const d = parsed.data;

  const fileError = documentFileError(d.fileData);
  if (fileError) return res.status(400).json({ error: fileError });

  const stored = await saveFile(`crew-documents/${member.id}`, d.fileName, d.fileData);
  const { rows } = await pool.query(
    `INSERT INTO crew_documents (crew_member_id, name, file_name, file_data, storage_key, uploaded_by_name)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, file_name, archived, archived_at, uploaded_by_name, created_at`,
    [member.id, d.name, d.fileName, stored.fileData, stored.storageKey, req.user.name],
  );
  await logAction({
    userId: req.user.id, action: 'CREATE', targetTable: 'crew_documents', targetId: rows[0].id,
    description: `Uploaded document "${d.name}" for ${member.name}`,
  });
  // A new copy of a document that is already on file under the same name
  // replaces it: the older current copy is archived (never deleted), so it
  // stays findable under Show archived / the Archive page.
  const { rowCount: replaced } = await pool.query(
    `UPDATE crew_documents SET archived = true, archived_at = now()
     WHERE crew_member_id = $1 AND archived = false AND id <> $2 AND lower(btrim(name)) = lower(btrim($3))`,
    [member.id, rows[0].id, d.name],
  );
  if (replaced > 0) {
    await logAction({
      userId: req.user.id, action: 'UPDATE', targetTable: 'crew_documents', targetId: rows[0].id,
      description: `Archived ${replaced} earlier cop${replaced === 1 ? 'y' : 'ies'} of "${d.name}" for ${member.name}, replaced by the new upload`,
    });
  }
  res.status(201).json({ ...rowToCamel(rows[0]), replacedCount: replaced });
});

// Renaming an already-uploaded document - a bulk multi-file upload (see
// CrewDetail.jsx DocumentsTab) auto-derives a name from each file's
// filename, which sometimes needs a quick fix.
const documentUpdateSchema = z.object({
  name: z.string().min(1),
});

router.patch('/:id/documents/:documentId', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });
  if (!assertNotArchived(member, res)) return;

  const parsed = documentUpdateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { rows } = await pool.query(
    `UPDATE crew_documents SET name = $1 WHERE id = $2 AND crew_member_id = $3
     RETURNING id, name, file_name, archived, archived_at, uploaded_by_name, created_at`,
    [parsed.data.name, req.params.documentId, member.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'crew_documents', targetId: req.params.documentId,
    description: `Renamed document to "${rows[0].name}" (${member.name})`,
  });
  res.json(rowToCamel(rows[0]));
});

// Files a document away once it's no longer needed on the active list
// (superseded by a newer certificate, no longer relevant) - a general
// manual action now, not tied to any expiry status. Archived documents
// drop off this crew member's active list, but stay reachable via the
// "Show archived" toggle here and the global search on the Archive page
// (see GET /documents/archived below) - nothing is ever deleted by this.
router.post('/:id/documents/:documentId/archive', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });
  if (!assertNotArchived(member, res)) return;

  const { rows } = await pool.query(
    `UPDATE crew_documents SET archived = true, archived_at = now() WHERE id = $1 AND crew_member_id = $2
     RETURNING id, name, file_name, archived, archived_at, uploaded_by_name, created_at`,
    [req.params.documentId, member.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'crew_documents', targetId: req.params.documentId,
    description: `Archived document "${rows[0].name}" (${member.name})`,
  });
  res.json(rowToCamel(rows[0]));
});

router.post('/:id/documents/:documentId/unarchive', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });
  if (!assertNotArchived(member, res)) return;

  const { rows } = await pool.query(
    `UPDATE crew_documents SET archived = false, archived_at = null WHERE id = $1 AND crew_member_id = $2
     RETURNING id, name, file_name, archived, archived_at, uploaded_by_name, created_at`,
    [req.params.documentId, member.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'crew_documents', targetId: req.params.documentId,
    description: `Unarchived document "${rows[0].name}" (${member.name})`,
  });
  res.json(rowToCamel(rows[0]));
});

router.delete('/:id/documents/:documentId', async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (forbiddenForCaManager(req, member)) return res.status(403).json({ error: 'Forbidden' });
  if (!assertNotArchived(member, res)) return;

  const { rows } = await pool.query(
    'DELETE FROM crew_documents WHERE id = $1 AND crew_member_id = $2 RETURNING name',
    [req.params.documentId, member.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'DELETE', targetTable: 'crew_documents', targetId: req.params.documentId,
    description: `Deleted document "${rows[0].name}" for ${member.name}`,
  });
  res.status(204).end();
});

// Global search across every archived document on every crew member, for
// the Archive page's own Documents tab - per the operator's explicit
// requirement that an archived document must stay findable later, since
// once it's filed away under one crew member's profile there's no other
// way to relocate it without remembering exactly whose it was. Matches
// loosely against either the document's own name or the crew member's
// name (whichever the operator actually remembers), capped at 100 results
// since this has no pagination UI. Deliberately does not include file_data
// (kept lightweight, matching the per-member list route above) - the
// frontend fetches the full PDF via the existing per-member GET route
// once a specific result is picked.
router.get('/documents/archived', requireRole(...ADMIN_ROLES), async (req, res) => {
  const q = (req.query.q || '').trim();
  const params = [];
  let where = 'cd.archived = true';
  if (q) {
    params.push(`%${q}%`);
    where += ` AND (cd.name ILIKE $${params.length} OR (cm.first_name || ' ' || cm.last_name) ILIKE $${params.length})`;
  }
  const { rows } = await pool.query(
    `SELECT cd.id, cd.crew_member_id, cd.name, cd.file_name, cd.archived_at, cd.uploaded_by_name,
            cm.first_name, cm.last_name
     FROM crew_documents cd
     JOIN crew_members cm ON cm.id = cd.crew_member_id
     WHERE ${where}
     ORDER BY cd.archived_at DESC NULLS LAST
     LIMIT 100`,
    params,
  );
  res.json(rows.map(rowToCamel).map((d) => ({ ...d, crewMemberName: `${d.firstName} ${d.lastName}` })));
});

// Clearance Form - the paper trail (SA 539 for cabin attendants, SA 586 for
// pilots) that gets a fresh sign-off box added every time a crew member
// clears a stage: aircraft type conversion/ground school, then check to
// line, then (pilots only) Training Captain and Check Captain. A pilot who
// converts onto another type or upgrades to Captain goes through the
// conversion/line-training stages again, so this is an append-only list
// (like checks) rather than a fixed one-per-person record. Only
// HOTC/HOFO/Flight Ops Admin can even reach this router (see requireRole
// above), so the signing-off "FSM/HOFO" is simply whichever of them is
// logged in and adding the entry - no separate signature step.
router.get('/:id/clearances', blockCaManager, async (req, res) => {
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });

  const { rows } = await pool.query(
    'SELECT * FROM crew_clearances WHERE crew_member_id = $1 ORDER BY created_at ASC',
    [member.id],
  );
  res.json(rows.map(rowToCamel));
});

const clearanceSchema = z.object({
  stage: z.enum([...new Set([...PILOT_CLEARANCE_STAGES, ...CA_CLEARANCE_STAGES])]),
  details: z.record(z.string(), z.any()).optional(),
  // Lets an already-completed real-world sign-off be backdated when this
  // crew member's history is first entered into the system, instead of
  // every entry reading as signed "today" - optional, defaults to now().
  signedAt: z.string().optional(),
});

router.post('/:id/clearances', async (req, res) => {
  if (!isClearanceSigner(req.user)) return res.status(403).json({ error: 'Only HOTC and HOFO can sign the clearance form' });
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (!assertNotArchived(member, res)) return;

  const parsed = clearanceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const allowedStages = member.type === 'PILOT' ? PILOT_CLEARANCE_STAGES : CA_CLEARANCE_STAGES;
  if (!allowedStages.includes(parsed.data.stage)) return res.status(400).json({ error: 'Invalid stage for this crew member type' });
  const signedAt = parsed.data.signedAt ? new Date(parsed.data.signedAt) : new Date();
  if (Number.isNaN(signedAt.getTime()) || (parsed.data.signedAt && isFutureDate(parsed.data.signedAt))) {
    return res.status(400).json({ error: 'Signed date cannot be in the future' });
  }

  const { rows } = await pool.query(
    `INSERT INTO crew_clearances (crew_member_id, stage, details, signed_by_name, signed_by_user_id, signed_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [member.id, parsed.data.stage, JSON.stringify(parsed.data.details || {}), req.user.name, req.user.id, signedAt],
  );
  await logAction({ userId: req.user.id, action: 'CREATE', targetTable: 'crew_clearances', targetId: rows[0].id });
  res.status(201).json(rowToCamel(rows[0]));
});

router.delete('/:id/clearances/:clearanceId', async (req, res) => {
  if (!isClearanceSigner(req.user)) return res.status(403).json({ error: 'Only HOTC and HOFO can sign the clearance form' });
  const member = await findCrewMember(req.params.id);
  if (!member) return res.status(404).json({ error: 'Not found' });
  if (!assertNotArchived(member, res)) return;
  const { rows } = await pool.query(
    'DELETE FROM crew_clearances WHERE id = $1 AND crew_member_id = $2 RETURNING id',
    [req.params.clearanceId, req.params.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({ userId: req.user.id, action: 'DELETE', targetTable: 'crew_clearances', targetId: req.params.clearanceId });
  res.status(204).send();
});

module.exports = router;
module.exports.listCrewWithCurrency = listCrewWithCurrency;
module.exports.hasIncompleteGroundSchool = hasIncompleteGroundSchool;
module.exports.createCrewMemberRecord = createCrewMemberRecord;
module.exports.FLEET_TO_AIRCRAFT_TYPE = FLEET_TO_AIRCRAFT_TYPE;
module.exports.lineCheckDueDay = lineCheckDueDay;
