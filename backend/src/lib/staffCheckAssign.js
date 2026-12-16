// Who a staff competency check can be given to: someone able to fill it in and
// assess it, who is not the person being checked.
const { resolveAssignee } = require('./assignee');
const { canAccessCompetencyChecks } = require('../middleware/roles');

// Returns the assignment's fields, or null if that person can't be given it.
async function staffCheckAssignee(assignedTo, candidateId) {
  const fields = await resolveAssignee(assignedTo);
  if (!assignedTo) return fields;
  if (assignedTo === candidateId || !canAccessCompetencyChecks({ role: fields.assignedToRole })) return null;
  return fields;
}

const CANNOT_ASSIGN = 'That person cannot conduct this check';

module.exports = { staffCheckAssignee, CANNOT_ASSIGN };
