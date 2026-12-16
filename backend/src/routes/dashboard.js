const express = require('express');
const pool = require('../../db/pool');
const { parsePgArray } = require('../../db/serialize');
const { requireAuth } = require('../middleware/auth');
const { requireRole, ADMIN_ROLES, UPGRADE_VARIANTS } = require('../middleware/roles');
const { listCrewWithCurrency } = require('./crew');
const { daysUntil, localDateString } = require('../lib/currency');
const { getRecentActivity } = require('../lib/activity');
const { needsAttentionFor, groundSchoolSigned } = require('../lib/newStarter');

const router = express.Router();

// Home Dashboard is HOTC/HOFO/Flight Ops Admin/Alternate only (v1) - the
// only roles with a whole-organization view today. Every number here is
// computed from data that already exists elsewhere (crew currency,
// checks, trainees, planning) - nothing here is a new source of truth,
// it's all aggregation over the same queries Currency Overview/Planning/
// Trainees already use, so the views can never disagree.
router.use(requireAuth);
router.use(requireRole(...ADMIN_ROLES));

const FLEET_VALUES = ['DASH_8', 'FOKKER_100', 'METRO_23', 'CA_DASH_8', 'CA_FOKKER_100'];

// None of these mean a check/competency has actually lapsed - 'ok' plus the
// three graduated advance-warning bands (important/due_soon/approaching,
// see backend/src/lib/currency.js's statusFor) are all just "not yet due,
// at varying urgency". Only 'overdue'/'not_completed' should ever count
// against a "current" headline stat.
const NOT_YET_DUE_STATUSES = ['ok', 'important', 'due_soon', 'approaching'];
// Everything that needs an actual look, closest-deadline-first through to
// never-done - used for Needs Attention and the "Not Yet Rostered" filter.
const URGENT_STATUSES = ['overdue', 'important', 'due_soon', 'approaching', 'not_completed'];

// A currency item (EP/IPC/PC/Line Check) only carries a real `rostered`
// flag (see crew.js itemsFor/crew_planned_checks.rostered) - a bare
// plannedDate or assigned examiner used to be enough to drop it from Needs
// Attention/the "Not Yet Rostered" filter, but neither is a firm
// commitment until "Mark rostered" is actually clicked (Planning.jsx), so
// a check with just a hopeful plannedDate could silently run past its due
// date with nobody having ever really booked it in - this closes that
// loophole. Ad-hoc/catalog competencies have no rostered concept of their
// own (`rostered` stays undefined for them), so a plannedDate there still
// counts as "in hand", same as before.
//
// Either way, a plan only counts as "in hand" while its own planned date
// hasn't itself already slipped by - once today is past the planned date
// with no check form actually created (`issued`) or competency completed,
// the plan clearly didn't happen, so this stops suppressing the alert
// rather than staying silent forever off a promise that was never kept.
function isInHand(i) {
  if (i.issued) return true;
  if (!i.plannedDate) return false;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (new Date(i.plannedDate) < today) return false;
  return i.rostered !== undefined ? !!i.rostered : true;
}

// Mirrors frontend/src/lib/checkNav.js's crewLinkForItem - lets a Home
// Dashboard row land straight on the specific check/tab rather than just
// the crew profile root.
const CHECK_SUB_TABS = {
  'Emergency Procedures': 'ep', IPC: 'ipc', 'Proficiency Check': 'pc', 'Line Check': 'linecheck',
  'Cabin Attendant Dash 8 Line Check': 'linecheck', 'Cabin Attendant F100 Line Check': 'linecheck',
};
function crewLinkForItem(memberId, label) {
  const subTab = CHECK_SUB_TABS[label];
  if (subTab) return `/crew/${memberId}?top=currency&sub=${subTab}`;
  if (label === 'Medical') return `/crew/${memberId}?top=medical`;
  // Everything else here is a competency (catalog-driven or a one-off ad
  // hoc one) - those live on their own Competencies tab now, not Expiration.
  return `/crew/${memberId}?top=competencies`;
}

// A crew member's currency/competency items aren't fleet-specific
// themselves (they belong to the person, e.g. Dangerous Goods), so a
// member holding more than one fleet counts toward each of them - matches
// how Currency Overview's own new fleet filter (frontend/src/pages/
// CurrencyOverview.jsx) already attributes a member's rows to every fleet
// they hold.
function fleetSnapshotFrom(members) {
  const stats = Object.fromEntries(FLEET_VALUES.map((f) => [f, { current: 0, total: 0 }]));
  for (const m of members) {
    for (const fleet of m.fleets) {
      if (!stats[fleet]) continue;
      stats[fleet].total += m.allItems.length;
      // The advance-warning bands aren't themselves a problem, so they
      // count toward "current" here too - matches the Crew Current
      // headline percentage's own definition above.
      stats[fleet].current += m.allItems.filter((i) => NOT_YET_DUE_STATUSES.includes(i.status)).length;
    }
  }
  return FLEET_VALUES.map((fleet) => ({
    fleet,
    current: stats[fleet].current,
    total: stats[fleet].total,
    percent: stats[fleet].total ? Math.round((stats[fleet].current / stats[fleet].total) * 100) : null,
  }));
}

function daysOverdue(dueDate) {
  if (!dueDate) return 0;
  const due = new Date(dueDate);
  const today = new Date();
  const dueDay = Date.UTC(due.getFullYear(), due.getMonth(), due.getDate());
  const todayDay = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((todayDay - dueDay) / (24 * 60 * 60 * 1000));
}

router.get('/summary', async (req, res) => {
  const members = await listCrewWithCurrency({ archived: false });
  const allItems = members.flatMap((m) => m.allItems.map((item) => ({ ...item, member: m })));

  const overdueItems = allItems.filter((i) => i.status === 'overdue');
  // Combines all three graduated advance-warning bands into one "Due Soon"
  // headline count - the KPI card stays a single number, even though each
  // item's own badge (Currency Overview, Crew list, crew profile) shows its
  // more specific important/due_soon/approaching band and colour.
  const dueSoonItems = allItems.filter((i) => i.status === 'important' || i.status === 'due_soon' || i.status === 'approaching');
  const notCompletedItems = allItems.filter((i) => i.status === 'not_completed');
  // "Current" for this headline stat means "nothing's actually a problem" -
  // the advance-warning bands are just that, advance warning, not an issue
  // yet, so they count toward 100% the same as ok. Only overdue/
  // not_completed should ever pull this below 100%.
  const currentCount = allItems.filter((i) => NOT_YET_DUE_STATUSES.includes(i.status)).length;

  const [
    { rows: activeTraineesRows },
    { rows: inTrainingChecksRows },
    { rows: groundSchoolRows },
    { rows: openFormRows },
    { rows: traineeRows },
    { rows: groundSchoolProgressRows },
    { rows: caProgressRows },
    { rows: lastActivityRows },
    { rows: upgradesInProgressRows },
    { rows: ctlCompletedRows },
    { rows: trainerCheckerCrewRows },
    { rows: clearanceRows },
    { rows: passedUpgradeRows },
    recentActivity,
  ] = await Promise.all([
    // "Active" = not yet past Check to Line, i.e. still going through
    // initial training rather than tracked as line-qualified crew.
    pool.query(
      `SELECT COUNT(*)::int AS n FROM trainees t
       WHERE t.archived = false
         AND NOT EXISTS (SELECT 1 FROM check_to_line_forms ctl WHERE ctl.trainee_id = t.id AND ctl.completed_at IS NOT NULL)`,
    ),
    // completed_at (not result) is the actual "is this check done" signal -
    // not every check type records a PASS/FAIL result (e.g. Emergency
    // Procedures uses a 1-5 score instead), so filtering on result IS NULL
    // was counting already-completed checks as still in progress. Scoped to
    // the recurring currency check types only (same set as checks.js's own
    // alerts/count) - Upgrade Records and Captain in Training are one-off
    // process forms, not periodic "in training" currency checks, and
    // counting them here badly inflated this card (e.g. an in-progress
    // Upgrade Record for an already-qualified line Captain showed up as
    // someone "in training", which they aren't).
    pool.query(
      `SELECT COUNT(*)::int AS n FROM checks
       WHERE completed_at IS NULL AND archived = false
         AND check_type IN ('EMERGENCY_PROCEDURES', 'RECURRENT_SIMULATOR', 'PILOT_LINE_CHECK', 'CABIN_ATTENDANT_LINE_CHECK')`,
    ),
    // Required ground school items not yet completed (and not N/A) per
    // trainee - blocks them progressing to the simulator.
    pool.query(
      `SELECT t.id AS trainee_id, t.first_name, t.last_name, t.fleet, COUNT(*)::int AS outstanding
       FROM trainees t
       JOIN ground_school_items gsi ON gsi.fleet = t.fleet AND gsi.syllabus_id IS NOT DISTINCT FROM t.syllabus_id AND gsi.required = true
       LEFT JOIN ground_school_progress gsp ON gsp.ground_school_item_id = gsi.id AND gsp.trainee_id = t.id
       WHERE t.archived = false
         AND gsp.completed_at IS NULL AND COALESCE((gsp.details->>'na')::boolean, false) = false
       GROUP BY t.id, t.first_name, t.last_name, t.fleet
       ORDER BY outstanding DESC`,
    ),
    // Check forms already issued and not yet completed - who they are with
    // and the date on them, for the Coming Up list.
    pool.query(
      `SELECT crew_member_id, check_type, details->>'variant' AS variant, details->>'date' AS date,
              details->>'actype' AS actype, assigned_to_name
       FROM checks
       WHERE completed_at IS NULL AND archived = false AND crew_member_id IS NOT NULL
         AND check_type IN ('EMERGENCY_PROCEDURES', 'RECURRENT_SIMULATOR', 'PILOT_LINE_CHECK', 'CABIN_ATTENDANT_LINE_CHECK',
                            'LIFE_JACKET', 'SMOKE_FIRE_TRAINING', 'F100_SLIDE_TRAINING')
       ORDER BY details->>'date' ASC NULLS LAST, created_at ASC`,
    ),
    pool.query(
      `SELECT id, first_name, last_name, type, role, fleet, phase FROM trainees
       WHERE archived = false ORDER BY last_name ASC`,
    ),
    // Ground school completion fraction - pilots and cabin attendants alike
    // now (ground_school_items/progress are fleet-scoped, not pilot-only -
    // see migration 0091). An N/A item counts the same as completed,
    // mirroring hasIncompleteGroundSchool's own "not outstanding" definition
    // above.
    pool.query(
      `SELECT t.id AS trainee_id,
              COUNT(*) FILTER (WHERE gsp.completed_at IS NOT NULL OR COALESCE((gsp.details->>'na')::boolean, false))::int AS complete,
              COUNT(*)::int AS total
       FROM trainees t
       JOIN ground_school_items gsi ON gsi.fleet = t.fleet AND gsi.syllabus_id IS NOT DISTINCT FROM t.syllabus_id AND gsi.required = true
       LEFT JOIN ground_school_progress gsp ON gsp.ground_school_item_id = gsi.id AND gsp.trainee_id = t.id
       WHERE t.archived = false
       GROUP BY t.id`,
    ),
    // Flight count + required-tasks sign-off fraction (cabin crew) - each
    // flight carries its own copy of the required tasks (see migration
    // 0007's flight_syllabus_progress comment and syllabus.js's GET
    // /flight/:flightId, which is the source of truth this mirrors), so
    // the total is the applicable item count times how many flights
    // they've logged, not just however many progress rows happen to
    // exist yet (most items have none until actually signed).
    pool.query(
      `SELECT t.id AS trainee_id,
              COUNT(DISTINCT f.id)::int AS flight_count,
              COUNT(DISTINCT si.id)::int AS items_per_flight,
              COUNT(fsp.syllabus_item_id) FILTER (WHERE fsp.completed_at IS NOT NULL)::int AS loft_complete
       FROM trainees t
       LEFT JOIN flights f ON f.trainee_id = t.id AND f.archived = false
       LEFT JOIN syllabus_items si ON si.fleet = t.fleet AND si.section = 'SYLLABUS'
         AND si.syllabus_id IS NOT DISTINCT FROM t.syllabus_id
         AND (si.role_scope = 'BOTH' OR si.role_scope = (CASE t.role WHEN 'CAPTAIN' THEN 'CAPTAIN_ONLY' WHEN 'FIRST_OFFICER' THEN 'FO_ONLY' ELSE 'BOTH' END)::role_scope)
       LEFT JOIN flight_syllabus_progress fsp ON fsp.flight_id = f.id AND fsp.syllabus_item_id = si.id
       WHERE t.archived = false AND t.type = 'CABIN_ATTENDANT'
       GROUP BY t.id`,
    ),
    pool.query(
      `SELECT t.id AS trainee_id, GREATEST(
         t.created_at,
         (SELECT MAX(created_at) FROM flights WHERE trainee_id = t.id),
         (SELECT MAX(completed_at) FROM ground_school_progress WHERE trainee_id = t.id),
         (SELECT MAX(completed_at) FROM syllabus_progress WHERE trainee_id = t.id),
         (SELECT MAX(fsp.completed_at) FROM flight_syllabus_progress fsp JOIN flights f ON f.id = fsp.flight_id WHERE f.trainee_id = t.id),
         (SELECT completed_at FROM check_to_line_forms WHERE trainee_id = t.id),
         (SELECT MAX(completed_at) FROM phase_completions WHERE trainee_id = t.id)
       ) AS last_activity
       FROM trainees t WHERE t.archived = false`,
    ),
    // Candidates currently partway through an Upgrade Record (Training/
    // Check Captain, Training/Check Cabin Attendant) are "in training" for
    // their new role just as much as an onboarding LOFT trainee is for
    // their first one - see the "In Training" unification below, which
    // folds these into the same headline count and progress list instead
    // of treating onboarding and upgrades as two unrelated things.
    pool.query(
      `SELECT c.id AS check_id, c.details, c.crew_member_id, cm.first_name, cm.last_name, cm.fleets, cm.type
       FROM checks c
       JOIN crew_members cm ON cm.id = c.crew_member_id
       WHERE c.check_type = 'UPGRADE_RECORD' AND c.completed_at IS NULL AND c.archived = false AND cm.archived = false
       ORDER BY cm.last_name ASC`,
    ),
    // The four "needs a Clearance Form" milestones below (ground school
    // complete, checked to line, upgraded to trainer, upgraded to checker)
    // each map 1:1 onto PILOT_CLEARANCE_STAGES/CA_CLEARANCE_STAGES - see
    // the clearanceAlerts computation for how these three feed it.
    pool.query('SELECT trainee_id, completed_at FROM check_to_line_forms WHERE completed_at IS NOT NULL'),
    pool.query(
      `SELECT cm.id, cm.first_name, cm.last_name, cm.type, u.role
       FROM crew_members cm JOIN users u ON u.id = cm.user_id
       WHERE cm.archived = false AND u.role IN ('TRAINING_CAPTAIN', 'CC', 'CA_TRAINER', 'CA_CHECKER')`,
    ),
    pool.query('SELECT trainee_id, crew_member_id, stage FROM crew_clearances'),
    // Upgrade Records completed with a PASS but not yet archived - the
    // candidate has already been promoted (see checks.js POST
    // /:id/apply-upgrade) and dropped out of the "In Training" count above
    // (completed_at is set), but the record itself is still sitting open on
    // the Upgrades tab until someone archives it. Surfaced here so that
    // doesn't just get forgotten.
    pool.query(
      `SELECT c.id AS check_id, c.details, c.crew_member_id, cm.first_name, cm.last_name
       FROM checks c
       JOIN crew_members cm ON cm.id = c.crew_member_id
       WHERE c.check_type = 'UPGRADE_RECORD' AND c.result = 'PASS' AND c.completed_at IS NOT NULL AND c.archived = false`,
    ),
    getRecentActivity(15),
  ]);

  // A crew profile whose person is still an active (non-archived) LOFT
  // trainee hasn't started their recurrent clock yet - their EP/IPC/PC/Line
  // Check reading "overdue" is expected, not something needing attention.
  // Matched by the crew_members.trainee_id link (set by the "new hire"
  // quick-add flow) and, as a fallback in case that link isn't set, by name.
  const activeTraineeIds = new Set(traineeRows.map((t) => t.id));
  const activeTraineeNames = new Set(traineeRows.map((t) => `${t.first_name} ${t.last_name}`.trim().toLowerCase()));
  const isActiveLoftTrainee = (member) => (
    (member.traineeId && activeTraineeIds.has(member.traineeId))
    || activeTraineeNames.has(member.name.trim().toLowerCase())
  );

  const clearanceStageSigned = new Set(
    clearanceRows.map((r) => `${r.trainee_id ? `trainee:${r.trainee_id}` : `crew:${r.crew_member_id}`}:${r.stage}`),
  );

  // The LOFT trainee a crew profile belongs to, by its link or else by name.
  const traineeIdOf = (member) => (
    (member.traineeId && activeTraineeIds.has(member.traineeId) && member.traineeId)
    || traineeRows.find((t) => `${t.first_name} ${t.last_name}`.trim().toLowerCase() === member.name.trim().toLowerCase())?.id
    || null
  );

  // Needs Attention is meant to be actionable: overdue or approaching-expiry
  // items that haven't already been rostered (see crew_planned_checks/
  // crew_competencies.planned_date, both already carried through onto each
  // item as plannedDate) - once something's booked in, it's in hand and
  // doesn't need a dashboard nudge. A real check form already issued/
  // assigned via the Checks tab counts as "in hand" too, even with no
  // separate planned date typed in (see crew.js's `issued`, set once an
  // active check record exists) - same fix as CurrencyOverview.jsx's own
  // Not Yet Rostered filter, which had the identical gap.
  // New hires wait for their ground school sign-off (see lib/newStarter.js).
  const attentionCurrencyItems = allItems.filter((i) => (
    URGENT_STATUSES.includes(i.status) && !isInHand(i)
    && needsAttentionFor(i, i.member, { isTrainee: isActiveLoftTrainee(i.member), traineeId: traineeIdOf(i.member), signed: clearanceStageSigned })
  ));
  const overdueAttention = attentionCurrencyItems
    .filter((i) => i.status === 'overdue')
    .sort((a, b) => (b.dueDate ? daysOverdue(b.dueDate) : Infinity) - (a.dueDate ? daysOverdue(a.dueDate) : Infinity));
  const notCompletedAttention = attentionCurrencyItems
    .filter((i) => i.status === 'not_completed')
    .sort((a, b) => a.member.name.localeCompare(b.member.name));
  // Important/due_soon/approaching all read the same "due in X days" way
  // below (daysOverdue works off the real due date, not the band), so they
  // share one list ordered closest-deadline-first.
  const dueSoonAttention = attentionCurrencyItems
    .filter((i) => i.status === 'important' || i.status === 'due_soon' || i.status === 'approaching')
    .sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));

  // "Needs a Clearance Form" - the operator's four milestones (ground
  // school complete, checked to line, upgraded to trainer, upgraded to
  // checker) each map onto one of PILOT_CLEARANCE_STAGES/CA_CLEARANCE_STAGES
  // (AIRCRAFT_CONVERSION/LINE_TRAINING/TRAINING_CAPTAIN or CA_TRAINER/
  // CHECK_CAPTAIN or CA_CHECKER). An entry is only ever inserted already
  // signed (see trainees.js/crew.js POST /:id/clearances), so its mere
  // existence for a stage means "done" - no separate signed/unsigned check
  // needed here.
  const ctlCompletedByTrainee = new Set(ctlCompletedRows.map((r) => r.trainee_id));
  // Auto-detect via real Ground School completion for both pilots and
  // cabin attendants now (ground_school_items/progress are fleet-scoped,
  // not pilot-only - see migration 0091) - this replaces the cabin
  // attendant-only manual "Ground School Complete" button (ready_for_loft_at),
  // which existed only because cabin attendants had no real checklist to
  // detect completion from. Pilots' own trigger already included the
  // "Aircraft Endorsement" item restored by migration 0086.
  const gsCompleteByTrainee = new Set(
    groundSchoolProgressRows.filter((r) => r.total > 0 && r.complete === r.total).map((r) => r.trainee_id),
  );

  const clearanceAlerts = [];
  for (const t of traineeRows) {
    if (t.type === 'PILOT' && gsCompleteByTrainee.has(t.id) && !clearanceStageSigned.has(`trainee:${t.id}:AIRCRAFT_CONVERSION`)) {
      clearanceAlerts.push({
        key: `clearance:trainee:${t.id}:AIRCRAFT_CONVERSION`,
        text: `${t.first_name} ${t.last_name} — aircraft endorsement complete — needs Clearance Form`,
        linkTo: `/trainees/${t.id}`,
      });
    }
    if (t.type === 'CABIN_ATTENDANT' && gsCompleteByTrainee.has(t.id) && !clearanceStageSigned.has(`trainee:${t.id}:GROUND_SCHOOL`)) {
      clearanceAlerts.push({
        key: `clearance:trainee:${t.id}:GROUND_SCHOOL`,
        text: `${t.first_name} ${t.last_name} — ground school complete — needs Clearance Form`,
        linkTo: `/trainees/${t.id}`,
      });
    }
    if (ctlCompletedByTrainee.has(t.id) && !clearanceStageSigned.has(`trainee:${t.id}:LINE_TRAINING`)) {
      clearanceAlerts.push({
        key: `clearance:trainee:${t.id}:LINE_TRAINING`,
        text: `${t.first_name} ${t.last_name} — checked to line — needs Clearance Form`,
        linkTo: `/trainees/${t.id}`,
      });
    }
  }
  for (const cm of trainerCheckerCrewRows) {
    const isPilot = cm.type === 'PILOT';
    const trainerStage = isPilot ? 'TRAINING_CAPTAIN' : 'CA_TRAINER';
    const checkerStage = isPilot ? 'CHECK_CAPTAIN' : 'CA_CHECKER';
    if ((cm.role === 'TRAINING_CAPTAIN' || cm.role === 'CA_TRAINER') && !clearanceStageSigned.has(`crew:${cm.id}:${trainerStage}`)) {
      clearanceAlerts.push({
        key: `clearance:crew:${cm.id}:${trainerStage}`,
        text: `${cm.first_name} ${cm.last_name} — upgraded to trainer — needs Clearance Form`,
        linkTo: `/crew/${cm.id}?top=clearance`,
      });
    }
    if ((cm.role === 'CC' || cm.role === 'CA_CHECKER') && !clearanceStageSigned.has(`crew:${cm.id}:${checkerStage}`)) {
      clearanceAlerts.push({
        key: `clearance:crew:${cm.id}:${checkerStage}`,
        text: `${cm.first_name} ${cm.last_name} — upgraded to checker — needs Clearance Form`,
        linkTo: `/crew/${cm.id}?top=clearance`,
      });
    }
  }

  // "Passed, ready to archive" - an Upgrade Record that's already been
  // completed with a PASS (and dropped out of the "In Training" count
  // above, since that's gated on completed_at) but is still sitting open
  // on the Upgrades tab. Links straight to that variant/candidate so
  // archiving it (the existing ArchiveButton on UpgradeRecordForm) is one
  // click away instead of having to hunt for it.
  const upgradeReadyAlerts = passedUpgradeRows.map((r) => {
    const variantConfig = UPGRADE_VARIANTS[r.details?.variant];
    return {
      key: `upgrade-ready:${r.check_id}`,
      text: `${r.first_name} ${r.last_name} — passed ${variantConfig?.label || 'Upgrade Record'} — ready to archive`,
      linkTo: `/staff?tab=upgrades&variant=${r.details?.variant}&crewMemberId=${r.crew_member_id}`,
    };
  });

  const needsAttention = [
    ...clearanceAlerts,
    ...upgradeReadyAlerts,
    // overdueAttention/notCompletedAttention/dueSoonAttention already cover
    // competencies (including one-off ones assigned to a single crew
    // member - see crew.js's activeCompetencies/itemsFor) alongside
    // EP/IPC/PC/Line Check, since they're all drawn from the same allItems
    // list - nothing extra needed here for those to alert on this page.
    // status mirrors the Overdue/Due Soon/Not Yet Completed summary cards
    // above (see Dashboard.jsx's CARD_STYLES) so a row's colour matches
    // whichever card it would otherwise only be countable under - the
    // frontend picks the actual colour, this just says which one.
    ...overdueAttention.map((i) => ({
      key: `currency:${i.member.id}:${i.label}`,
      text: i.dueDate
        ? `${i.member.name} — ${i.label} — overdue by ${daysOverdue(i.dueDate)} day${daysOverdue(i.dueDate) === 1 ? '' : 's'} — not yet rostered`
        : `${i.member.name} — ${i.label} — never completed — not yet rostered`,
      linkTo: crewLinkForItem(i.member.id, i.label),
      status: 'overdue',
    })),
    ...notCompletedAttention.map((i) => ({
      key: `currency:${i.member.id}:${i.label}`,
      text: `${i.member.name} — ${i.label} — not yet completed — not yet rostered`,
      linkTo: crewLinkForItem(i.member.id, i.label),
      status: 'not_completed',
    })),
    ...dueSoonAttention.map((i) => {
      const daysUntil = -daysOverdue(i.dueDate);
      return {
        key: `currency:${i.member.id}:${i.label}`,
        text: `${i.member.name} — ${i.label} — due in ${daysUntil} day${daysUntil === 1 ? '' : 's'} — not yet rostered`,
        linkTo: crewLinkForItem(i.member.id, i.label),
        status: 'due_soon',
      };
    }),
    // A single flight not covering every syllabus item isn't a problem worth
    // an attention nudge - that's normal, expected progress (items get
    // signed off gradually across many flights), not a stalled backlog.
    // That reminder belongs on the trainee's own LOFT package (SyllabusPanel's
    // phase-outstanding summary), not here.
    ...groundSchoolRows.filter((r) => {
      const trainee = traineeRows.find((t) => t.id === r.trainee_id);
      // The sign-off may be on the trainee record or on their crew profile.
      const profile = trainee && allItems.find((i) => traineeIdOf(i.member) === trainee.id)?.member;
      return trainee && groundSchoolSigned(clearanceStageSigned, trainee.type, { traineeId: trainee.id, crewMemberId: profile?.id });
    }).map((r) => ({
      key: `groundschool:${r.trainee_id}`,
      text: `${r.first_name} ${r.last_name} — ${r.outstanding} course${r.outstanding === 1 ? '' : 's'}/exam${r.outstanding === 1 ? '' : 's'} outstanding before simulator`,
      linkTo: `/trainees/${r.trainee_id}`,
    })),
  ];

  // Coming Up: everything due in the next 45 days (checks and competencies
  // alike), whether or not anyone has planned it, with what has been done about
  // it - rostered, a check form issued, who it is with. Anything already booked
  // within the 45 days is listed too, even when its due date is later or has
  // passed. Not LOFT trainees, whose clocks have not started.
  const FORM_LABEL = {
    EMERGENCY_PROCEDURES: () => 'Emergency Procedures',
    RECURRENT_SIMULATOR: (f) => (f.variant === 'IPC_PC' ? 'IPC' : 'Proficiency Check'),
    PILOT_LINE_CHECK: () => 'Line Check',
    CABIN_ATTENDANT_LINE_CHECK: (f) => (/fokker|f100/i.test(f.actype || '') ? 'Cabin Attendant F100 Line Check' : 'Cabin Attendant Dash 8 Line Check'),
    LIFE_JACKET: () => 'Life Jacket Training',
    SMOKE_FIRE_TRAINING: () => '3 Yearly Smoke & Fire',
    F100_SLIDE_TRAINING: () => 'F100 Slide Training',
  };
  const formFor = new Map();
  for (const f of openFormRows) {
    const key = `${f.crew_member_id}|${FORM_LABEL[f.check_type](f)}`;
    if (!formFor.has(key)) formFor.set(key, { date: f.date, assignedToName: f.assigned_to_name });
  }
  const COMING_UP_DAYS = 45;
  const withinWindow = (date) => {
    if (!date) return false;
    const n = daysUntil(date);
    return n >= 0 && n <= COMING_UP_DAYS;
  };
  const day = (value) => (value ? localDateString(new Date(value)) : null);
  const comingUp = allItems
    .filter((i) => !isActiveLoftTrainee(i.member) && i.status !== 'in_training')
    .filter((i) => withinWindow(i.dueDate) || withinWindow(i.plannedDate))
    .map((i) => {
      const form = i.issued ? formFor.get(`${i.member.id}|${i.label}`) : null;
      const dueInWindow = withinWindow(i.dueDate);
      return {
        key: `${i.member.id}:${i.label}`,
        date: dueInWindow ? day(i.dueDate) : day(i.plannedDate),
        dueDate: day(i.dueDate),
        daysLeft: i.dueDate ? daysUntil(i.dueDate) : null,
        overdue: i.status === 'overdue',
        status: i.status,
        crewMemberName: i.member.name,
        fleets: i.member.fleets,
        label: i.label,
        // Checks have a roster step and a form; competencies have neither.
        isCheck: i.rostered !== undefined,
        rostered: !!i.rostered,
        issued: !!i.issued,
        // Refresher Training already done for the coming line check.
        refresherDone: !!i.refresherDone,
        plannedDate: day(i.plannedDate),
        assignedToName: (form && form.assignedToName) || i.plannedAssignedToName || null,
        formDate: (form && form.date) || null,
        linkTo: crewLinkForItem(i.member.id, i.label),
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.crewMemberName.localeCompare(b.crewMemberName));

  const gsByTrainee = Object.fromEntries(groundSchoolProgressRows.map((r) => [r.trainee_id, r]));
  const caByTrainee = Object.fromEntries(caProgressRows.map((r) => [r.trainee_id, r]));
  const lastActivityByTrainee = Object.fromEntries(lastActivityRows.map((r) => [r.trainee_id, r.last_activity]));

  const STALE_DAYS = 14;
  const traineeProgress = traineeRows.map((t) => {
    const lastActivity = lastActivityByTrainee[t.id] || null;
    const daysSinceActivity = lastActivity
      ? Math.round((Date.now() - new Date(lastActivity).getTime()) / (24 * 60 * 60 * 1000))
      : null;
    const base = {
      id: t.id,
      name: `${t.first_name} ${t.last_name}`,
      fleet: t.fleet,
      type: t.type,
      lastActivity: lastActivity ? new Date(lastActivity).toISOString() : null,
      stalled: daysSinceActivity === null || daysSinceActivity >= STALE_DAYS,
      linkTo: `/trainees/${t.id}`,
    };
    if (t.type === 'PILOT') {
      const gs = gsByTrainee[t.id] || { complete: 0, total: 0 };
      return { ...base, phase: t.phase, groundSchoolComplete: gs.complete, groundSchoolTotal: gs.total };
    }
    const ca = caByTrainee[t.id] || { flight_count: 0, items_per_flight: 0, loft_complete: 0 };
    return {
      ...base,
      flightCount: ca.flight_count,
      loftComplete: ca.loft_complete,
      loftTotal: ca.flight_count * ca.items_per_flight,
    };
  });

  // Folded into the same "In Training" list as onboarding trainees above -
  // a candidate partway through an Upgrade Record is just as much "in
  // training" (for their new role) as a LOFT trainee is for their first
  // one, and treating them as two unrelated things is exactly what the
  // operator flagged as confusing about the old separate "Active Trainees"/
  // "Checks In Progress" cards.
  const upgradeProgress = upgradesInProgressRows.map((r) => ({
    id: `upgrade:${r.check_id}`,
    name: `${r.first_name} ${r.last_name}`,
    fleet: parsePgArray(r.fleets)[0],
    type: r.type,
    isUpgrade: true,
    variantLabel: UPGRADE_VARIANTS[r.details?.variant]?.label || 'Upgrade Record',
    lastActivity: null,
    stalled: false,
    linkTo: `/staff?tab=upgrades&variant=${r.details?.variant}&crewMemberId=${r.crew_member_id}`,
  }));

  res.json({
    summary: {
      overdue: overdueItems.length,
      dueSoon: dueSoonItems.length,
      notCompleted: notCompletedItems.length,
      notYetRostered: attentionCurrencyItems.length,
      // Unifies onboarding trainees (not yet past Check to Line) with
      // candidates partway through an Upgrade Record into one "In
      // Training" headline count - see traineeProgress below for the
      // matching combined list.
      inTraining: activeTraineesRows[0].n + upgradesInProgressRows.length,
      inTrainingChecks: inTrainingChecksRows[0].n,
      crewCurrentPercent: allItems.length ? Math.round((currentCount / allItems.length) * 100) : 100,
    },
    needsAttention: needsAttention.slice(0, 8),
    needsAttentionTotal: needsAttention.length,
    comingUp,
    fleetSnapshot: fleetSnapshotFrom(members),
    traineeProgress: [...traineeProgress, ...upgradeProgress],
    recentActivity,
  });
});

module.exports = router;
