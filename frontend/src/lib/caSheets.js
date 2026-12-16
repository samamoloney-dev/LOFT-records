// The cabin attendant duty sheets, worded as on the paper records: SA 541
// (Dash 8, Rev 26/03) and SA 542 (Fokker 100, Rev 26/03). Each heading takes one
// tick and one comment; the lines under it say what it covers. The heading keys
// match backend/src/lib/caLineTraining.js.

const DASH8_HEADINGS = [
  ['signingOn', 'Signing on'],
  ['grooming', 'Grooming Up To Standard'],
  ['onTime', 'On Time Performance'],
  ['preFlight', 'Complete Pre-Flight Duties'],
  ['preTakeOff', 'Pre-take off Duties'],
  ['inFlight', 'In-flight Duties'],
  ['descent', 'Descent'],
  ['landing', 'Landing'],
  ['ground', 'Ground Duties'],
  ['signOff', 'Sign Off'],
];

const FOKKER_HEADINGS = [
  ['signingOn', 'Signing on'],
  ['grooming', 'Grooming Up To Standard'],
  ['onTime', 'On Time Performance'],
  ['preFlight', 'Complete Pre-Flight Duties'],
  ['preTakeOff', 'Pre-take off Duties (Applicable to Position)'],
  ['inFlight', 'In-flight Duties'],
  ['descent', 'Descent'],
  ['landingGround', 'Landing/Ground Duties'],
  ['signOff', 'Sign Off'],
];

const PRE_FLIGHT = ['Security Checks', 'Pre-flight Checklist', 'CA Briefing', 'Brief with Flight Crew', 'Report to terminal'];
const FIRST_PRE_TAKE_OFF = [
  'Collect Paperwork', 'Escort Passengers', 'Emergency Exit Brief (row 1/row 10)', 'Safety Demonstration',
  'Secure Cabin/Galley', 'Correct Cabin Secure Procedure', 'Brace Position & OLDABC',
];
const SIGNING_ON = ['How to sign on', 'Check Passenger Manifest', 'Check In-tray & White Board', 'Correct PPE worn/Ramp awareness'];
const EARLY_GROUND = ['Security Check Complete', 'Cleaning Duties'];
const EARLY_IN_FLIGHT = ['Conduct Service', 'Fill out stock form (return sector)'];

const DASH8_TASKS = {
  // Flight 1
  first: {
    signingOn: SIGNING_ON,
    preFlight: PRE_FLIGHT,
    preTakeOff: FIRST_PRE_TAKE_OFF,
    inFlight: EARLY_IN_FLIGHT,
    descent: ['Secure Area of Responsibility', 'Correct Cabin Secure Procedure'],
    ground: EARLY_GROUND,
  },
  // Flight 2
  second: {
    preFlight: PRE_FLIGHT,
    preTakeOff: FIRST_PRE_TAKE_OFF,
    inFlight: EARLY_IN_FLIGHT,
    descent: ['Secure Galley', 'Advise CA1 Cabin Secure'],
    ground: EARLY_GROUND,
  },
  // Flights 3 to 8, and any extra Dash 8-300 flight
  full300: {
    preFlight: PRE_FLIGHT,
    preTakeOff: [
      'Welcome Pax/Check Boarding Passes', 'Announce Welcome PA', 'Conduct Headcount/Close Overhead Lockers',
      'Close FD Door/FWD Pax Door', 'Emergency Exit Brief (Row 1/Row 10)', 'Announce Safety PA',
      'Secure Area of Responsibility', 'Correct Cabin Secure Procedure', 'Brace Position & OLDABC',
    ],
    inFlight: ['Dim the Cabin Lights', 'Conduct Service', 'Check on Flight Crew/Pax/Toilet'],
    descent: ['Announce Descent PA', 'Secure Cabin'],
    landing: ['Announce Taxiing in PA'],
    ground: ['Advise Captain when all pax are off', 'Escort Pax to terminal/close the gate', 'Cleaning Duties'],
  },
  // Flights 9 and 10, and any extra Dash 8-100 flight
  dash100: {
    preFlight: ['Security Checks', 'Pre-flight Checklist', 'Brief with Flight Crew', 'Report to terminal'],
    preTakeOff: [
      'Collect Paperwork/Escort Pax', 'Hand paperwork to Flight Crew', 'Welcome Pax/Check Boarding Passes',
      'Announce Welcome PA', 'Conduct Headcount', 'Close Overhead Lockers', 'Emergency Exit Brief (Row 1 & 4)',
      'Announce Safety PA', 'Secure Cabin & Galley', 'Call Cabin Secure', 'Brace Position & OLDABC',
    ],
    inFlight: ['Dim the Cabin Lights', 'Conduct Service with Tray/coffee card', 'Check on Crew/Pax every 20 minutes', 'Complete Stock Form (return sec.)'],
    descent: ['Announce Descent PA', 'Correct Cabin Secure Procedure'],
    landing: ['Announce Taxiing in PA'],
    ground: ['Advise Captain when all pax are off', 'Escort Pax to terminal/close the gate', 'Complete security checks', 'Cleaning Duties'],
  },
};

const FOKKER_TASKS = {
  preFlight: ['Security Checks', 'Pre-flight Checklist', 'Crew Briefings'],
  preTakeOff: [
    'Collect Paperwork/Escort Passengers', 'Correct Boarding Position', 'Check Boarding Passes/Welcome Pax', 'Deliver Welcome PA',
    'Headcount/Close Overhead Lockers', 'Close FWD Pax Door/Flight Deck Door', 'ARM Door/Cross Check', 'Emergency Exit Briefs/Row 19',
    'Safety Demonstration', 'Cabin Secure/Secure Galley/Toilets', 'Correct Cabin Secure Procedure', 'Brace Position & OLDABC',
  ],
  inFlight: ['Dim Lights', 'Cart Set Up/Deliver Service', 'Check on Crew/Pax/Toilet', 'Stock Replenishment/Tidy Galley'],
  descent: ['Correct Descent Procedure Followed'],
  landingGround: ['Taxiing in PA', 'Disarm Door/Cross Check', 'Disembark Pax', 'Security Checks/Cleaning Duties'],
};

// The sheet for one flight. `loftNo` is its place in the record; on the Dash 8
// the aircraft flown decides between the 8-300 and 8-100 sheets.
export function caSheetFor(fleet, { loftNo, aircraft } = {}) {
  if (fleet === 'CA_FOKKER_100') {
    return {
      title: 'Fokker 100',
      hasPeriod: true,
      hasPosition: true,
      rows: FOKKER_HEADINGS.map(([key, label]) => ({ key, label, tasks: FOKKER_TASKS[key] || [] })),
    };
  }
  const is100 = aircraft === 'Dash 8-100';
  let tasks = DASH8_TASKS.full300;
  if (is100) tasks = DASH8_TASKS.dash100;
  else if (loftNo === 1) tasks = DASH8_TASKS.first;
  else if (loftNo === 2) tasks = DASH8_TASKS.second;
  return {
    title: is100 ? 'Dash 8-100' : 'Dash 8-300',
    hasPeriod: false,
    // The 8-100 sheets have no Position box.
    hasPosition: !is100,
    rows: DASH8_HEADINGS.map(([key, label]) => ({ key, label, tasks: tasks[key] || [] })),
  };
}

// Required Flights (SA 541 page 4) that a trainer ticks on a flight. The two
// Dash 8-100 flights count themselves from the aircraft flown.
export const DASH8_REQUIRED_ON_FLIGHT = [
  ['NON_APU', 'Non-APU Aircraft Turn Around'],
  ['REFUEL_PAX', 'Refuelling with Pax Onboard'],
  ['BROOME_CUSTODIAL', 'Broome Custodial Flight'],
  ['WLU_MEK_MOG', 'WLU/MEK/MOG RPT'],
  ['LTN_LEO', 'LTN/LEO RPT'],
];
