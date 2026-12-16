const express = require('express');
const { z } = require('zod');
const pool = require('../../db/pool');
const { rowToCamel } = require('../../db/serialize');
const { requireAuth } = require('../middleware/auth');
const { canAccessTraineeRecord, isAdmin } = require('../middleware/roles');
const { resolveAssignee } = require('../lib/assignee');
const { logAction } = require('../lib/audit');
const { localDateString } = require('../lib/currency');
const { NTS_MARKERS } = require('../../db/phase4-items');
const { FLEET_TO_AIRCRAFT_TYPE } = require('./crew');
const { loadCaRecord } = require('../lib/caLineTraining');

const router = express.Router();

router.use(requireAuth);

async function assertTraineeVisible(req, res, traineeId) {
  const { rows } = await pool.query('SELECT * FROM trainees WHERE id = $1', [traineeId]);
  if (rows.length === 0) {
    res.status(404).json({ error: 'Not found' });
    return null;
  }
  const trainee = rowToCamel(rows[0]);
  if (!canAccessTraineeRecord(req.user, trainee)) {
    res.status(403).json({ error: 'Forbidden' });
    return null;
  }
  // Matches trainees.js's own GET /:id and flights.js's assertTraineeVisible -
  // an archived trainee's record (and, by the same rule, everything hung
  // off it - this Check to Line included) is admin-only once archived, not
  // just read-only to everyone who could see it before. Without this, a
  // non-admin who already knew/guessed the traineeId could still reach a
  // since-archived trainee's Check to Line directly by URL even though the
  // trainee itself is hidden from them everywhere else in the app.
  if (trainee.archived && !isAdmin(req.user)) {
    res.status(403).json({ error: 'Forbidden' });
    return null;
  }
  return trainee;
}

// Assessing a Check to Line is for cabin attendants specifically the Checker's
// job (Check Cabin Attendant or Cabin Attendant Manager). A CA Trainer can fill
// in the preparation checklist and recommend the trainee, as on the paper form,
// but not record the result. Pilot Check to Line is unchanged from
// canAccessTraineeRecord alone.
function canAssessCheckToLine(user, trainee) {
  if (trainee.type !== 'CABIN_ATTENDANT') return true;
  return isAdmin(user) || user.role === 'CA_CHECKER' || user.role === 'CA_MANAGER';
}

// What a CA Trainer may save: the checklist (with the recommendation), comments
// and the two signatures on the preparation checklist.
const PREPARATION_FIELDS = ['assessmentItems', 'comments', 'assessorSignature', 'assessorSignatureAt', 'candidateSignature', 'candidateSignatureAt'];
const canOnlyPrepare = (user, trainee) => trainee.type === 'CABIN_ATTENDANT' && user.role === 'CA_TRAINER';

// The last line of the cabin attendant checklist is the recommendation itself.
const CA_RECOMMENDATION = 'Satisfactorily completed all items of the training record and discussion list; recommended for a Check to Line';
const OVERRIDE_ROLES = ['HOTC', 'HOFO'];

// What still stands between this trainee and Check to Line. Nothing for pilots,
// or once HOTC or HOFO have overridden it.
async function caShortfall(trainee) {
  if (trainee.type !== 'CABIN_ATTENDANT') return [];
  const { rows } = await pool.query('SELECT override_at FROM check_to_line_forms WHERE trainee_id = $1', [trainee.id]);
  if (rows[0]?.override_at) return [];
  return (await loadCaRecord(trainee)).missing;
}

function shortfallError(res, missing) {
  return res.status(409).json({
    error: `The line training record is not complete. ${missing.join('. ')}. HOTC or HOFO can override this with a reason.`,
    missing,
  });
}

// Archive view - browses archived Check to Line forms across all trainees,
// unlike the per-trainee route below.
router.get('/', async (req, res) => {
  if (req.query.archived !== 'true' || !isAdmin(req.user)) {
    return res.status(400).json({ error: 'traineeId is required' });
  }

  const { rows } = await pool.query(
    `SELECT ctl.*, t.first_name, t.last_name, t.type AS trainee_type, t.fleet AS trainee_fleet
     FROM check_to_line_forms ctl
     JOIN trainees t ON t.id = ctl.trainee_id
     WHERE ctl.archived = true
     ORDER BY ctl.archived_at DESC`,
  );
  res.json(rows.map(rowToCamel));
});

router.get('/:traineeId', async (req, res) => {
  const trainee = await assertTraineeVisible(req, res, req.params.traineeId);
  if (!trainee) return;

  const { rows: formRows } = await pool.query('SELECT * FROM check_to_line_forms WHERE trainee_id = $1', [trainee.id]);
  // Pilot Check to Line items are an admin-editable catalog (form_key
  // CHECK_TO_LINE, one item set per fleet) - see Syllabus > Check Forms.
  // Cabin attendant items stay the fixed 6-item list in CtlForm.jsx.
  // Includes archived items too (unlike the admin catalog view) - a
  // historical Check to Line that already ticked a since-archived item
  // would otherwise silently lose that row entirely (see frontend
  // lib/checkFormItems.js visibleCheckFormItems, which the form applies).
  const { rows: itemRows } = trainee.type === 'CABIN_ATTENDANT'
    ? { rows: [] }
    : await pool.query(
      `SELECT * FROM check_form_items WHERE form_key = 'CHECK_TO_LINE' AND fleet = $1
       ORDER BY sort_order ASC, created_at ASC`,
      [trainee.fleet],
    );
  res.json({
    form: formRows[0] ? rowToCamel(formRows[0]) : null,
    items: itemRows.map(rowToCamel),
    ntsMarkers: NTS_MARKERS,
    ...(trainee.type === 'CABIN_ATTENDANT' ? { missing: (await loadCaRecord(trainee)).missing } : {}),
  });
});

const upsertSchema = z.object({
  sectorDetails: z.record(z.string(), z.any()).optional(),
  assessmentItems: z.record(z.string(), z.any()).optional(),
  ntsScores: z.record(z.string(), z.any()).optional(),
  comments: z.string().nullable().optional(),
  overallResult: z.enum(['PASS', 'FAIL']).nullable().optional(),
  overallScore: z.number().int().min(1).max(5).nullable().optional(),
  assessorSignature: z.string().nullable().optional(),
  candidateSignature: z.string().nullable().optional(),
  assessorSignatureAt: z.iso.datetime().nullable().optional(),
  candidateSignatureAt: z.iso.datetime().nullable().optional(),
  assignedTo: z.string().uuid().nullable().optional(),
});

router.put('/:traineeId', async (req, res) => {
  const trainee = await assertTraineeVisible(req, res, req.params.traineeId);
  if (!trainee) return;
  const preparing = canOnlyPrepare(req.user, trainee);
  if (!preparing && !canAssessCheckToLine(req.user, trainee)) {
    return res.status(403).json({ error: 'Only a Check Cabin Attendant, Cabin Attendant Manager, or admin can complete and sign this Check to Line' });
  }
  if (preparing && Object.keys(req.body || {}).some((key) => !PREPARATION_FIELDS.includes(key))) {
    return res.status(403).json({ error: 'The result and assignment of a Check to Line are for the Check Cabin Attendant' });
  }

  const parsed = upsertSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const d = parsed.data;

  // Once this Check to Line has a named assignee, only that person may
  // fill it in, complete it, and sign it - mirrors checks.js's own
  // assignedTo safeguard. Admins keep an override.
  const { rows: existingCtlRows } = await pool.query(
    'SELECT assigned_to, overall_result, completed_at FROM check_to_line_forms WHERE trainee_id = $1',
    [req.params.traineeId],
  );
  if (preparing && (existingCtlRows[0]?.overall_result || existingCtlRows[0]?.completed_at)) {
    return res.status(409).json({ error: 'This Check to Line has already been assessed' });
  }
  const existingAssignedTo = existingCtlRows[0]?.assigned_to || null;
  // The assignee is the checker; the trainer's preparation comes before them.
  if (!preparing && existingAssignedTo && existingAssignedTo !== req.user.id && !isAdmin(req.user)) {
    return res.status(403).json({ error: 'Only the assigned examiner can complete and sign this check' });
  }

  if (d.overallResult === 'PASS' || d.assessmentItems?.[CA_RECOMMENDATION] === true) {
    const missing = await caShortfall(trainee);
    if (missing.length) return shortfallError(res, missing);
  }

  // Distinguish "assignedTo not sent, leave as-is" from "assignedTo: null,
  // unassign" - zod would otherwise turn both into undefined.
  const hasAssignedTo = Object.prototype.hasOwnProperty.call(req.body, 'assignedTo');
  if (hasAssignedTo && !isAdmin(req.user)) {
    return res.status(403).json({ error: 'Only HOTC, HOFO and Flight Ops Admin can assign checks' });
  }
  // Snapshot name/ARN/role as plain text so they survive the assignee's
  // account later being deleted, instead of resolving them live off a join.
  const assignee = hasAssignedTo
    ? await resolveAssignee(d.assignedTo)
    : { assignedToName: null, assignedToArn: null, assignedToRole: null };

  const { rows } = await pool.query(
    `INSERT INTO check_to_line_forms
       (trainee_id, fleet, sector_details, assessment_items, nts_scores, comments,
        overall_result, overall_score, assessor_signature, candidate_signature, assigned_to, assigned_to_name, assigned_to_arn, assigned_to_role)
     VALUES ($1, $2, COALESCE($3, '{}'::jsonb), COALESCE($4, '{}'::jsonb), COALESCE($5, '{}'::jsonb), $6, $7, $8, $9, $10, $11, $12, $13, $14)
     ON CONFLICT (trainee_id) DO UPDATE SET
       sector_details = COALESCE($3, check_to_line_forms.sector_details),
       assessment_items = COALESCE($4, check_to_line_forms.assessment_items),
       nts_scores = COALESCE($5, check_to_line_forms.nts_scores),
       comments = COALESCE($6, check_to_line_forms.comments),
       overall_result = COALESCE($7, check_to_line_forms.overall_result),
       overall_score = COALESCE($8, check_to_line_forms.overall_score),
       assessor_signature = COALESCE($9, check_to_line_forms.assessor_signature),
       candidate_signature = COALESCE($10, check_to_line_forms.candidate_signature),
       assigned_to = CASE WHEN $15 THEN $11::uuid ELSE check_to_line_forms.assigned_to END,
       assigned_to_name = CASE WHEN $15 THEN $12 ELSE check_to_line_forms.assigned_to_name END,
       assigned_to_arn = CASE WHEN $15 THEN $13 ELSE check_to_line_forms.assigned_to_arn END,
       assigned_to_role = CASE WHEN $15 THEN $14 ELSE check_to_line_forms.assigned_to_role END
     RETURNING *`,
    [
      trainee.id,
      trainee.fleet,
      d.sectorDetails ? JSON.stringify(d.sectorDetails) : null,
      d.assessmentItems ? JSON.stringify(d.assessmentItems) : null,
      d.ntsScores ? JSON.stringify(d.ntsScores) : null,
      d.comments ?? null,
      d.overallResult ?? null,
      d.overallScore ?? null,
      d.assessorSignature ?? null,
      d.candidateSignature ?? null,
      d.assignedTo ?? null,
      assignee.assignedToName,
      assignee.assignedToArn,
      assignee.assignedToRole,
      hasAssignedTo,
    ],
  );

  if (d.assessorSignatureAt !== undefined || d.candidateSignatureAt !== undefined) {
    const { rows: stamped } = await pool.query(
      `UPDATE check_to_line_forms SET assessor_signature_at = COALESCE($2, assessor_signature_at),
         candidate_signature_at = COALESCE($3, candidate_signature_at) WHERE trainee_id = $1 RETURNING *`,
      [trainee.id, d.assessorSignatureAt ?? null, d.candidateSignatureAt ?? null],
    );
    rows[0] = stamped[0];
  }

  const form = rowToCamel(rows[0]);
  await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'check_to_line_forms', targetId: form.id });
  res.json(form);
});

router.post('/:traineeId/override', async (req, res) => {
  const trainee = await assertTraineeVisible(req, res, req.params.traineeId);
  if (!trainee) return;
  if (!OVERRIDE_ROLES.includes(req.user.role)) return res.status(403).json({ error: 'Only HOTC or HOFO can override this' });
  if (trainee.type !== 'CABIN_ATTENDANT') return res.status(400).json({ error: 'Only cabin attendant Check to Line has this hold' });
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'Give the reason for the override' });

  const { rows } = await pool.query(
    `INSERT INTO check_to_line_forms (trainee_id, fleet, override_reason, override_by_name, override_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (trainee_id) DO UPDATE SET override_reason = $3, override_by_name = $4, override_at = now()
     RETURNING *`,
    [trainee.id, trainee.fleet, reason, req.user.name],
  );
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'check_to_line_forms', targetId: rows[0].id,
    description: `Overrode the Check to Line hold for ${trainee.firstName} ${trainee.lastName}: ${reason}`,
  });
  res.json(rowToCamel(rows[0]));
});

router.post('/:traineeId/complete', async (req, res) => {
  const trainee = await assertTraineeVisible(req, res, req.params.traineeId);
  if (!trainee) return;
  if (!canAssessCheckToLine(req.user, trainee)) {
    return res.status(403).json({ error: 'Only a Check Cabin Attendant, Cabin Attendant Manager, or admin can complete and sign this Check to Line' });
  }

  const { rows } = await pool.query('SELECT * FROM check_to_line_forms WHERE trainee_id = $1', [trainee.id]);
  if (rows.length === 0) return res.status(404).json({ error: 'No CTL form to complete' });
  const form = rowToCamel(rows[0]);
  if (!form.overallResult) return res.status(400).json({ error: 'overallResult must be set before completing' });

  // Completing Check to Line finishes the trainee's LOFT package - it does
  // not archive the trainee record itself (that only happens once they're
  // actually promoted onto the Crew roster, see trainees.js
  // promote-to-crew, at which point the trainee record becomes redundant).
  // Computed once in JS (rather than two separate SQL now() calls) so the
  // CTL's own completedAt and the Line Check anchor it starts always agree
  // to the same instant.
  // An admin backfilling a Check to Line that was actually conducted earlier
  // can pass the real date as completedDate (YYYY-MM-DD); it's stored as noon
  // in the operator's timezone so localDateString reads back the same day.
  // Everyone else (and any call without it) completes as of now.
  let completedAt = new Date();
  if (req.body?.completedDate !== undefined) {
    if (!isAdmin(req.user)) return res.status(403).json({ error: 'Only HOTC, HOFO and Flight Ops Admin can set the Check to Line date' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(req.body.completedDate))) return res.status(400).json({ error: 'completedDate must be YYYY-MM-DD' });
    completedAt = new Date(`${req.body.completedDate}T04:00:00Z`);
    // Compared as Perth calendar days: the stored noon-Perth instant is still ahead
    // of "now" for the first hours of the same Perth day.
    if (Number.isNaN(completedAt.getTime()) || String(req.body.completedDate) > localDateString()) return res.status(400).json({ error: 'completedDate must be a valid date that is not in the future' });
  }
  // A date given by an admin records a check already conducted on paper, so the
  // record in the app doesn't hold it back.
  if (req.body?.completedDate === undefined) {
    const missing = await caShortfall(trainee);
    if (missing.length) return shortfallError(res, missing);
  }
  const { rows: updatedRows } = await pool.query(
    'UPDATE check_to_line_forms SET completed_at = $2 WHERE id = $1 RETURNING *',
    [form.id, completedAt],
  );
  await logAction({
    userId: req.user.id, action: 'COMPLETE', targetTable: 'check_to_line_forms', targetId: trainee.id,
    description: `Completed Check to Line for ${trainee.firstName} ${trainee.lastName}`,
  });

  // A new-hire trainee (see trainees.js POST / newHire handling) already
  // has a linked crew profile from day one, so there's no separate
  // "promote to crew" step coming for them - do here what that step would
  // otherwise do: start their Line Check anniversary from this completion
  // date (pilots only - that's what line_check_anchor_date drives), and
  // archive the now-redundant trainee record. line_check_anchor_date is a
  // DATE column - see currency.js's localDateString for why this can't
  // just be now() cast straight to a date.
  if (trainee.type === 'PILOT') {
    const { rows: linkedCrew } = await pool.query('SELECT id FROM crew_members WHERE trainee_id = $1', [trainee.id]);
    if (linkedCrew.length > 0) {
      await pool.query('UPDATE crew_members SET line_check_anchor_date = $2 WHERE id = $1', [linkedCrew[0].id, localDateString(completedAt)]);
      await pool.query('UPDATE trainees SET archived = true, archived_at = now() WHERE id = $1', [trainee.id]);
      await logAction({
        userId: req.user.id, action: 'UPDATE', targetTable: 'crew_members', targetId: linkedCrew[0].id,
        description: `Started Line Check anniversary for ${trainee.firstName} ${trainee.lastName} from Check to Line completion`,
      });
      // Also file a genuine Line Check record on the crew profile's own
      // Check Forms tab, same as promote-to-crew does for a returning
      // crew member's conversion (see trainees.js) - the anchor date above
      // only drives the due-date math, it was never an actual form on file.
      // Item checklist deliberately left blank (this CTL's fixed 6-item
      // list isn't the same checklist as the recurring Line Check form).
      const crewFullName = `${trainee.firstName} ${trainee.lastName}`;
      const lineCheckDetails = {
        date: localDateString(completedAt), assessorId: form.assignedTo, assessor: form.assignedToName,
        assessorArn: form.assignedToArn, actype: FLEET_TO_AIRCRAFT_TYPE[trainee.fleet], comments: form.comments || '',
        results: {}, seatCheck: [],
        assessorSig: form.assessorSignature || form.assignedToName || null,
        candidateSig: form.candidateSignature || crewFullName,
      };
      const { rows: lineCheckRows } = await pool.query(
        `INSERT INTO checks (crew_member_id, crew_member_name, check_type, applies_to, assigned_to, assigned_to_name, assigned_to_arn, assigned_to_role, details, result, score, completed_at)
         VALUES ($1, $2, 'PILOT_LINE_CHECK', 'PILOT', $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          linkedCrew[0].id, crewFullName, form.assignedTo, form.assignedToName, form.assignedToArn, form.assignedToRole,
          JSON.stringify(lineCheckDetails), form.overallResult, form.overallScore, completedAt,
        ],
      );
      await logAction({
        userId: req.user.id, action: 'CREATE', targetTable: 'checks', targetId: lineCheckRows[0].id,
        description: `Filed Line Check for ${crewFullName} from their completed Check to Line`,
      });
      // The whole LOFT package (trainee record above, and this Check to
      // Line form) archives together once complete, per the operator's
      // explicit request - matches promote-to-crew's identical treatment
      // for a returning crew member's conversion. Only reached here for an
      // already-linked new-hire pilot; everyone else (including a CA, or a
      // pilot/CA returning to LOFT for a fleet conversion) still goes
      // through the separate promote-to-crew step, which archives the CTL
      // form itself at that later point instead - completing the CTL alone
      // must not archive it out from under an admin who hasn't promoted
      // them yet.
      await pool.query('UPDATE check_to_line_forms SET archived = true, archived_at = now() WHERE id = $1', [form.id]);
    }
  }

  res.json(rowToCamel(updatedRows[0]));
});

router.post('/:traineeId/archive', async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Only HOTC, HOFO and Flight Ops Admin can archive checks' });

  const { rows: existingRows } = await pool.query('SELECT * FROM check_to_line_forms WHERE trainee_id = $1', [req.params.traineeId]);
  if (existingRows.length === 0) return res.status(404).json({ error: 'No CTL form found for this trainee' });
  const existing = rowToCamel(existingRows[0]);
  if (!existing.completedAt) return res.status(400).json({ error: 'Check to Line must be completed before it can be archived' });

  const { rows } = await pool.query(
    'UPDATE check_to_line_forms SET archived = true, archived_at = now() WHERE trainee_id = $1 RETURNING *',
    [req.params.traineeId],
  );
  await logAction({ userId: req.user.id, action: 'ARCHIVE', targetTable: 'check_to_line_forms', targetId: rows[0].id });
  res.json(rowToCamel(rows[0]));
});

router.post('/:traineeId/unarchive', async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Only HOTC, HOFO and Flight Ops Admin can unarchive checks' });

  const { rows } = await pool.query(
    'UPDATE check_to_line_forms SET archived = false, archived_at = null WHERE trainee_id = $1 RETURNING *',
    [req.params.traineeId],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'No CTL form found for this trainee' });
  await logAction({ userId: req.user.id, action: 'UNARCHIVE', targetTable: 'check_to_line_forms', targetId: rows[0].id });
  res.json(rowToCamel(rows[0]));
});

module.exports = router;
