// A Metro IPC has two parts: the simulator part (the form as it always was) and
// an RNP part, flown in a second simulator or in the aircraft because the Metro
// simulator has no GPS. Both must fall within 28 days; the check counts as done
// on the date of the RNP part. Part 1 failing fails the check outright. See
// routes/checks.js PATCH and docs in the form itself.
const { isPlausibleDate, isFutureDate } = require('./dates');

const RNP_DAYS = 28;
const FLOWN_IN = ['SIMULATOR', 'AIRCRAFT'];
const RESULTS = ['PASS', 'FAIL'];
// What the RNP examiner and the admins may write into details.rnp.
const RNP_FIELDS = [
  'date', 'flownIn', 'fstdNumber', 'fstdType', 'aircraftReg',
  'groundComponent', 'enrouteCruise', 'result', 'comments',
  'examinerSig', 'examinerSigAt', 'applicantSig', 'applicantSigAt',
];

const isTwoPartIpc = (check) => check.checkType === 'RECURRENT_SIMULATOR'
  && check.details?.variant === 'IPC_PC' && check.details?.actype === 'Metro';

const rnpExaminerId = (check) => check.details?.rnp?.examinerId || null;

const dayMs = 86400000;
const toMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
const daysBetween = (from, to) => Math.round((toMs(to) - toMs(from)) / dayMs);

// Who can be the RNP examiner: Metro and IPC ticked on their Staff profile (no
// role is eligible without them), and in the aircraft not a Simulator Only
// examiner. `user` has role, fleets, checkAccess.
function examinerProblem(user, flownIn) {
  if (!user) return 'That examiner was not found';
  if (user.role === 'FLIGHT_OPS_ADMIN') return 'Flight Ops Admin cannot conduct checks';
  if (!(user.fleets || []).includes('METRO_23') || !(user.checkAccess || []).includes('IPC')) {
    return 'The RNP examiner must have Metro and IPC ticked on their Staff profile';
  }
  if (flownIn === 'AIRCRAFT' && user.role === 'SIMULATOR_ONLY') {
    return 'A Simulator Only examiner cannot conduct the RNP part in the aircraft';
  }
  return null;
}

// Whether the RNP part can be finished as it stands (it carries a result).
// part1Date is the date of the simulator part.
function finishProblem(rnp, part1Date) {
  if (!rnp.date || !isPlausibleDate(rnp.date)) return 'Enter the date of the RNP part';
  if (isFutureDate(rnp.date)) return 'The RNP date is in the future - check the date (and year) entered';
  if (rnp.date < part1Date) return 'The RNP part cannot be dated before the simulator part';
  if (daysBetween(part1Date, rnp.date) > RNP_DAYS) {
    return `The RNP part is more than ${RNP_DAYS} days after the simulator part (${part1Date}), so part 1 has lapsed - a new IPC is needed`;
  }
  if (!FLOWN_IN.includes(rnp.flownIn)) return 'Say whether the RNP part was flown in the other simulator or the aircraft';
  if (!rnp.examinerId) return 'Assign the RNP examiner first';
  if (!RESULTS.includes(rnp.groundComponent) || !RESULTS.includes(rnp.enrouteCruise)) {
    return 'Mark both the Ground Component and the Enroute Cruise as pass or fail';
  }
  if (rnp.result === 'PASS' && (rnp.groundComponent !== 'PASS' || rnp.enrouteCruise !== 'PASS')) {
    return 'The RNP part can only be passed when both components are passed';
  }
  if (!rnp.examinerSig || !rnp.applicantSig) return 'Both the examiner and the applicant must sign the RNP part';
  return null;
}

module.exports = { RNP_DAYS, RNP_FIELDS, FLOWN_IN, RESULTS, isTwoPartIpc, rnpExaminerId, examinerProblem, finishProblem, daysBetween };
