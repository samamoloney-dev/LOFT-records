// Cabin attendant line training record: SA 541 (Dash 8) and SA 542 (Fokker 100).
// The flight sheets' wording lives in frontend/src/lib/caSheets.js; here are the
// headings that must each be ticked at least once, and what has to be done
// before Check to Line.
const pool = require('../../db/pool');
const { rowToCamel } = require('../../db/serialize');

const COMMON_HEADINGS = {
  signingOn: 'Signing on',
  grooming: 'Grooming Up To Standard',
  onTime: 'On Time Performance',
  preFlight: 'Complete Pre-Flight Duties',
  preTakeOff: 'Pre-take off Duties',
  inFlight: 'In-flight Duties',
  descent: 'Descent',
};

const HEADINGS = {
  CA_DASH_8: { ...COMMON_HEADINGS, landing: 'Landing', ground: 'Ground Duties', signOff: 'Sign Off' },
  CA_FOKKER_100: { ...COMMON_HEADINGS, landingGround: 'Landing/Ground Duties', signOff: 'Sign Off' },
};

const MIN_FLIGHTS = { CA_DASH_8: 10, CA_FOKKER_100: 6 };

// SA 541 page 4. The Fokker record has no required flights.
const REQUIRED_FLIGHTS = {
  CA_DASH_8: [
    { key: 'DASH100_X2', label: 'Dash 100 x 2 Flights (Minimum)', needed: 2, fromAircraft: 'Dash 8-100' },
    { key: 'NON_APU', label: 'Non-APU Aircraft Turn Around', needed: 1 },
    { key: 'REFUEL_PAX', label: 'Refuelling with Pax Onboard', needed: 1 },
    { key: 'BROOME_CUSTODIAL', label: 'Broome Custodial Flight', needed: 1 },
    { key: 'WLU_MEK_MOG', label: 'WLU/MEK/MOG RPT', needed: 1 },
    { key: 'LTN_LEO', label: 'LTN/LEO RPT', needed: 1 },
  ],
  CA_FOKKER_100: [],
};

// Flights 9 and 10 of the Dash 8 record are the Dash 8-100 sheets.
function defaultDash8Aircraft(loftNo) {
  return loftNo === 9 || loftNo === 10 ? 'Dash 8-100' : 'Dash 8-300';
}

function headingsFor(fleet) {
  return HEADINGS[fleet] || HEADINGS.CA_DASH_8;
}

// Everything the record shows for one trainee, and what is still missing.
async function loadCaRecord(trainee) {
  const [{ rows: flightRows }, { rows: manualRows }, { rows: discussionRows }] = await Promise.all([
    pool.query('SELECT * FROM flights WHERE trainee_id = $1 ORDER BY date ASC, created_at ASC', [trainee.id]),
    pool.query('SELECT * FROM ca_required_flights WHERE trainee_id = $1 ORDER BY completed_date ASC', [trainee.id]),
    pool.query(
      `SELECT si.id, si.description, si.notes, si.required,
              -- a tick from before the results were recorded counts as satisfactory
              COALESCE(sp.result, CASE WHEN sp.completed_at IS NOT NULL THEN 'SATISFACTORY' END) AS result,
              sp.comment, sp.completed_at, sp.signed_off_by AS signed_off_by_id, sp.signed_off_by_name
       FROM syllabus_items si
       LEFT JOIN syllabus_progress sp ON sp.syllabus_item_id = si.id AND sp.trainee_id = $1
       WHERE si.fleet = $2 AND si.syllabus_id IS NOT DISTINCT FROM $3 AND si.section = 'DISCUSSION'
         -- a line since replaced stays only on a record that answered it
         AND (NOT si.retired OR sp.completed_at IS NOT NULL)
       ORDER BY si.sort_order ASC NULLS LAST, si.description ASC`,
      [trainee.id, trainee.fleet, trainee.syllabusId],
    ),
  ]);
  const flights = flightRows.map(rowToCamel);
  const completed = flights.filter((f) => f.locked);
  const headingLabels = headingsFor(trainee.fleet);

  const headings = Object.entries(headingLabels).map(([key, label]) => ({
    key, label, flights: flights.filter((f) => f.caSheet?.ticks?.[key]).length,
  }));

  const manual = manualRows.map(rowToCamel);
  const requiredFlights = (REQUIRED_FLIGHTS[trainee.fleet] || []).map((r) => {
    const fromFlights = r.fromAircraft
      ? completed.filter((f) => f.sectorDetails?.aircraft === r.fromAircraft)
      : flights.filter((f) => f.caSheet?.required?.[r.key]);
    const entries = [
      ...fromFlights.map((f) => ({ flightId: f.id, date: f.date, byName: f.trainingCaptainName })),
      ...manual.filter((m) => m.key === r.key).map((m) => ({ id: m.id, date: m.completedDate, byName: m.signedByName })),
    ].sort((a, b) => new Date(a.date) - new Date(b.date));
    return { key: r.key, label: r.label, needed: r.needed, automatic: !!r.fromAircraft, entries, done: entries.length >= r.needed };
  });

  const discussion = discussionRows.map(rowToCamel);
  const minFlights = MIN_FLIGHTS[trainee.fleet] || 0;

  const missing = [];
  if (completed.length < minFlights) missing.push(`Flights: ${completed.length} of ${minFlights} completed`);
  const untickedHeadings = headings.filter((h) => h.flights === 0).map((h) => h.label);
  if (untickedHeadings.length) missing.push(`Not ticked on any flight: ${untickedHeadings.join(', ')}`);
  const outstandingRequired = requiredFlights.filter((r) => !r.done).map((r) => r.label);
  if (outstandingRequired.length) missing.push(`Required flights: ${outstandingRequired.join(', ')}`);
  const unanswered = discussion.filter((d) => d.required && !d.result).length;
  if (unanswered) missing.push(`Discussion list: ${unanswered} line${unanswered === 1 ? '' : 's'} not answered`);

  return {
    fleet: trainee.fleet,
    minFlights,
    completedFlights: completed.length,
    headings,
    requiredFlights,
    discussion,
    unsatisfactory: discussion.filter((d) => d.result === 'UNSATISFACTORY').length,
    missing,
  };
}

module.exports = { HEADINGS, MIN_FLIGHTS, REQUIRED_FLIGHTS, headingsFor, defaultDash8Aircraft, loadCaRecord };
