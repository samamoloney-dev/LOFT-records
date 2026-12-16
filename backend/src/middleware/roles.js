// Role rules per docs/project-brief.md Section 4.
const { baseFleet } = require('../lib/fleetOrder');

// Alternate: a staff role with the same access as HOTC/HOFO everywhere in
// the app, with one deliberate exception - it cannot sign the Clearance
// Form (see crew.js isClearanceSigner), which stays HOTC/HOFO-only.
const ADMIN_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE'];
// Flight Ops Admin is deliberately excluded here (and from every other
// checking-related list below) - per the operator's explicit rule, Flight
// Ops Admin cannot conduct any checking. They keep every other admin
// capability (ADMIN_ROLES above) - archiving, editing records, etc. - just
// not this one.
const CHECK_ROLES = ['HOTC', 'HOFO', 'ALTERNATE', 'EXAMINER'];
// Cabin Attendant Manager joins CA Trainer/CA Checker as CA-scoped-only for
// general trainee/crew record access (see canAccessTraineeRecord below) -
// their Emergency Procedures authority for pilots is granted separately
// (see checks.js canAccessCheckType and lib/checkAccess.js isEligibleForCheck),
// since that's deliberately not fleet-scoped.
const CA_ONLY_ROLES = ['CA_TRAINER', 'CA_CHECKER', 'CA_MANAGER'];

// Every role the operator counts as a "trainer": Training Captain, Check
// Captain, Examiner, Check Cabin Attendant, Trainer Cabin Attendant, Cabin
// Attendant Manager, Ground Instructor, HOFO, HOTC and Alternate -
// deliberately excludes Flight Ops Admin.
const TRAINER_ROLES = ['TRAINING_CAPTAIN', 'CC', 'EXAMINER', 'CA_CHECKER', 'CA_TRAINER', 'CA_MANAGER', 'GROUND_INSTRUCTOR', 'HOFO', 'HOTC', 'ALTERNATE'];

// Pre-Simulator Assessment sign-off is narrower still - only the roles who
// actually fly with the candidate before the simulator.
const PRE_SIM_ASSESSOR_ROLES = ['TRAINING_CAPTAIN', 'CC', 'EXAMINER'];

// The Initial Take-Off & Landing Assessment (SA_575, Fokker 100/Dash 8
// pilot trainees) can only be filled in and signed off by a Check Captain
// or Examiner - unlike Check to Line, HOTC/HOFO/Flight Ops Admin do not
// get an editing exception here, only view access via canAccessTraineeRecord.
const LANDING_ASSESSMENT_EDIT_ROLES = ['CC', 'EXAMINER'];

// Who must hold (and is eligible to conduct) a current Ground Instructor
// Competency Check (SA_520, renewed every 12 months) - per the operator's
// explicit correction, the dedicated Ground Instructor role is exempt
// (their qualification for the role already covers this, so the check
// itself would be redundant on them) - only Simulator Only Examiner and
// anyone individually ticked for Emergency Procedures checkAccess on their
// Staff profile ("EP trainers") actually need this. HOTC/HOFO/Alternate/
// Examiner/CA Checker/CA Manager do NOT need it just by virtue of their
// role/checking authority - only if they're separately ticked as an EP
// trainer.
function isGroundInstructorCheckEligible(user) {
  return user.role === 'SIMULATOR_ONLY'
    || (user.checkAccess || []).includes('EMERGENCY_PROCEDURES');
}

// Flight Standards Personnel (Air) Competency Check (SA_518) - every staff
// member who trains or checks pilots/cabin crew in the air must hold a
// current one, renewed every 24 months. Unlike isGroundInstructorCheckEligible,
// Examiners are deliberately excluded - per the operator's explicit request,
// Examiners do not require this check (they still conduct/assess it, since
// that's gated by canAccessChecks/CHECK_ROLES below, not this list). Simulator
// Only Examiner is included, per the operator's explicit request - they
// still check pilots in the simulator, just not on the line.
const PERSONNEL_AIR_COMPETENCY_ROLES = ['TRAINING_CAPTAIN', 'CC', 'CA_TRAINER', 'CA_CHECKER', 'CA_MANAGER', 'SIMULATOR_ONLY'];

// Which SA_518 form sub-section (2a/2b/3a/3b) applies to a given eligible
// role - fixed per check at creation time (see personnel-checks.js) so a
// later role change doesn't rewrite history.
const PERSONNEL_AIR_COMPETENCY_SECTION = {
  TRAINING_CAPTAIN: 'TRAINING_PILOT',
  CC: 'CHECK_PILOT',
  CA_TRAINER: 'TRAINING_CABIN_CREW',
  CA_CHECKER: 'CHECK_CABIN_CREW',
  // Cabin Attendant Manager covers both training and checking - CHECK_CABIN_CREW
  // is the more senior of the two sections, same rationale as a Check Cabin
  // Attendant covering a Trainer's scope.
  CA_MANAGER: 'CHECK_CABIN_CREW',
  // Simulator Only Examiner only ever checks (never trains) - mirrors Check
  // Captain's own section.
  SIMULATOR_ONLY: 'CHECK_PILOT',
};

// Upgrade Records (SA 507/510/522/523 - Training Captain, Check Captain,
// Training Cabin Attendant, Check Cabin Attendant) - only checkers and
// examiners administer these, per the operator's explicit request. Fleet
// scoping (each checker only sees candidates on their own fleet(s)) is
// handled by the candidate picker (see checks.js's UPGRADE_RECORD branch
// of canAccessCheckType for general access, and UpgradePicker.jsx on the
// frontend for the fleet-scoped candidate list).
const UPGRADE_CHECKER_ROLES = ['CC', 'EXAMINER', 'CA_CHECKER', 'CA_MANAGER'];
// The staff role a candidate is upgraded to once their record is completed
// and passed (see checks.js POST /:id/apply-upgrade), and which crew type
// (PILOT/CABIN_ATTENDANT) is eligible to be a candidate for each variant.
const UPGRADE_VARIANTS = {
  TRAINING_CAPTAIN: { targetRole: 'TRAINING_CAPTAIN', crewType: 'PILOT', label: 'Training Captain Upgrade' },
  CHECK_CAPTAIN: { targetRole: 'CC', crewType: 'PILOT', label: 'Check Captain Upgrade' },
  TRAINING_CABIN_ATTENDANT: { targetRole: 'CA_TRAINER', crewType: 'CABIN_ATTENDANT', label: 'Training Cabin Attendant Upgrade' },
  CHECK_CABIN_ATTENDANT: { targetRole: 'CA_CHECKER', crewType: 'CABIN_ATTENDANT', label: 'Check Cabin Attendant Upgrade' },
};

// Continuous Improvement (post-IPC/PC candidate survey + trend analytics)
// is deliberately narrower than the usual admin trio - Flight Ops Admin is
// excluded, per the operator's explicit request. The survey itself can be
// filled in by whoever can already conduct a RECURRENT_SIMULATOR check
// (mirrors checks.js canAccessCheckType).
const CONTINUOUS_IMPROVEMENT_ROLES = ['HOTC', 'HOFO', 'ALTERNATE'];
// Flight Ops Admin excluded - see CHECK_ROLES above.
const SURVEY_FILL_ROLES = ['HOTC', 'HOFO', 'ALTERNATE', 'EXAMINER', 'SIMULATOR_ONLY'];

// Staff-profile check access ticks (Staff page). These decide which staff
// show up as selectable assessors/assignees on each check form - they don't
// change who can access the Checks tab itself (still role-based, above).
const CHECK_ACCESS_TYPES = ['PC', 'IPC', 'LINE_CHECK', 'CHECK_TO_LINE', 'EMERGENCY_PROCEDURES'];

// Anyone who trains or checks trainees (pilot or cabin crew side) can log a
// flight - Check Captain conducts LOFT too, per the operator's explicit
// correction, not just Training Captain. Combined with canAccessTraineeRecord
// below, CA Trainer/CA Checker are still limited to Cabin Attendant trainees
// only.
const FLIGHT_CREATOR_ROLES = [
  'HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE', 'EXAMINER',
  'TRAINING_CAPTAIN', 'CC', 'CA_TRAINER', 'CA_CHECKER', 'CA_MANAGER',
];

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

function isAdmin(user) {
  return ADMIN_ROLES.includes(user.role);
}

function canAccessChecks(user) {
  return CHECK_ROLES.includes(user.role);
}

// Ground Instructor Competency Check (SA_520) and Personnel (Air)
// Competency Check (SA_518) specifically - Cabin Attendant Manager can
// complete/assess both of these (per the operator's explicit request),
// unlike the broader canAccessChecks (which also covers pilot-only
// Recurrent Sim/EP access CA Manager must NOT get - see
// canAccessCheckType's EMERGENCY_PROCEDURES/RECURRENT_SIMULATOR handling
// in checks.js, which grants CA Manager EP access separately and on
// purpose but keeps them out of Recurrent Sim). Deliberately its own
// function rather than widening canAccessChecks itself.
function canAccessCompetencyChecks(user) {
  return canAccessChecks(user) || user.role === 'CA_MANAGER';
}

// Certificate Generator (frontend/src/pages/CertificateGenerator.jsx) -
// per the operator's explicit request, HOTC/HOFO/Flight Ops Admin/
// Alternate/Ground Instructor plus anyone individually ticked for
// Emergency Procedures checkAccess ("EP trainers" - same flag
// isGroundInstructorCheckEligible above checks), not everyone who can
// merely view/manage the checklist itself (that stays ADMIN_ROLES-only,
// same as every other Syllabus tab section - see certificate-checklist.js).
const CERTIFICATE_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE', 'GROUND_INSTRUCTOR'];
function canAccessCertificates(user) {
  return CERTIFICATE_ROLES.includes(user.role) || (user.checkAccess || []).includes('EMERGENCY_PROCEDURES');
}

function isCaOnlyRole(user) {
  return CA_ONLY_ROLES.includes(user.role);
}

// Staff who train or check on particular fleets see LOFT records only for
// trainees of their own kind (pilot staff: pilots; cabin attendant staff:
// cabin attendants) on a fleet ticked on their Staff profile. Nobody here sees
// a trainee on another fleet, and a profile with no fleet ticked sees none.
// The Cabin Attendant Manager (cabin attendants of any fleet), the admin roles,
// Ground Instructor and Simulator Only are not limited by fleet.
const FLEET_SCOPED_TRAINEE_ROLES = ['TRAINING_CAPTAIN', 'CC', 'EXAMINER', 'CA_TRAINER', 'CA_CHECKER'];

// CA Trainer / CA Checker / CA Manager manage Cabin Attendant records only, and
// cannot create or view Pilot records.
function canAccessTraineeRecord(user, trainee) {
  if (isCaOnlyRole(user)) {
    if (trainee.type !== 'CABIN_ATTENDANT') return false;
  } else if (FLEET_SCOPED_TRAINEE_ROLES.includes(user.role) && trainee.type !== 'PILOT') {
    return false;
  }
  if (FLEET_SCOPED_TRAINEE_ROLES.includes(user.role)) {
    return (user.fleets || []).map(baseFleet).includes(baseFleet(trainee.fleet));
  }
  if (isCaOnlyRole(user)) return true;
  // A trainee's own login sees their own record only - not the rest of the
  // trainee roster (the screens already send them to their own page; this makes
  // the server hold the same line).
  if (user.role === 'TRAINEE') {
    return !!user.trainee && user.trainee.id === trainee.id;
  }
  return true;
}

// The roles that run the department. Only these may hand out, change or remove
// these roles, delete such an account or reset its password - otherwise any
// admin-level role (Alternate, Flight Ops Admin) could promote itself.
// SAFETY_MANAGER counts as HOTC for access (see middleware/auth.js), so it is
// listed by its stored role here.
const TOP_ROLES_STORED = ['HOTC', 'HOFO', 'SAFETY_MANAGER'];
function isTopRoleHolder(user) {
  return ['HOTC', 'HOFO'].includes(user.role);
}

// Archived records are visible only to HOTC, HOFO, Flight Ops Admin.
function canAccessArchived(user) {
  return isAdmin(user);
}

// Only whoever created a flight record may edit it - this lock does not
// transfer just because someone else also holds a flight-creator role.
// Admins keep an override, same as every other assignee-style lock in this
// app (checks.js/ctl.js's own assignedTo) - without it, a flight opened by
// an admin (e.g. during onboarding/setup) or by a trainer no longer around
// to finish it would sit open forever, permanently blocking that trainee's
// next flight for everyone (see the CA Trainer "one open flight at a time"
// rule this can otherwise deadlock).
function canEditFlight(user, flight) {
  return flight.trainingCaptainId === user.id || isAdmin(user);
}

// Trainee may acknowledge only their own flight debrief.
function canAcknowledgeFlight(user, flight) {
  return user.role === 'TRAINEE' && !!user.trainee && user.trainee.id === flight.traineeId;
}

module.exports = {
  ADMIN_ROLES,
  CHECK_ROLES,
  CA_ONLY_ROLES,
  TRAINER_ROLES,
  PRE_SIM_ASSESSOR_ROLES,
  LANDING_ASSESSMENT_EDIT_ROLES,
  isGroundInstructorCheckEligible,
  canAccessCertificates,
  PERSONNEL_AIR_COMPETENCY_ROLES,
  PERSONNEL_AIR_COMPETENCY_SECTION,
  UPGRADE_CHECKER_ROLES,
  UPGRADE_VARIANTS,
  CONTINUOUS_IMPROVEMENT_ROLES,
  SURVEY_FILL_ROLES,
  CHECK_ACCESS_TYPES,
  FLIGHT_CREATOR_ROLES,
  requireRole,
  isAdmin,
  canAccessChecks,
  canAccessCompetencyChecks,
  isCaOnlyRole,
  canAccessTraineeRecord,
  TOP_ROLES_STORED,
  isTopRoleHolder,
  canAccessArchived,
  canEditFlight,
  canAcknowledgeFlight,
};
