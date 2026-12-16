// New hires have nothing completed on day one, so Needs Attention leaves them
// out until "ground school complete" has been signed on their Clearance Form
// (Ground School Completed for cabin attendants, Aircraft Conversion Completed
// for pilots). Signed, anything still missing shows - the safeguard.
//
// A new hire is an active LOFT trainee, or a crew profile with nothing at all
// on record (added without a LOFT record).
const GROUND_SCHOOL_STAGE = { PILOT: 'AIRCRAFT_CONVERSION', CABIN_ATTENDANT: 'GROUND_SCHOOL' };

const nothingOnRecord = (member) => member.allItems.length > 0 && member.allItems.every((i) => !i.dueDate);

// signed: Set of "trainee:<id>:<STAGE>" / "crew:<id>:<STAGE>".
const groundSchoolSigned = (signed, type, { traineeId, crewMemberId }) => (
  (!!traineeId && signed.has(`trainee:${traineeId}:${GROUND_SCHOOL_STAGE[type]}`))
  || (!!crewMemberId && signed.has(`crew:${crewMemberId}:${GROUND_SCHOOL_STAGE[type]}`))
);

// Whether this crew member's item belongs in Needs Attention. For a LOFT
// trainee it is their courses only: recurrent checks start once they are
// checked to line.
function needsAttentionFor(item, member, { isTrainee, traineeId, signed }) {
  if (!isTrainee && !nothingOnRecord(member)) return true;
  if (!groundSchoolSigned(signed, member.type, { traineeId, crewMemberId: member.id })) return false;
  return isTrainee ? item.rostered === undefined : true;
}

module.exports = { needsAttentionFor, groundSchoolSigned, nothingOnRecord };
