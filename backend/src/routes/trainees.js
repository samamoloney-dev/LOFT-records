const express = require('express');
const { z } = require('zod');
const pool = require('../../db/pool');
const { rowToCamel, parsePgArray } = require('../../db/serialize');
const { requireAuth } = require('../middleware/auth');
const { canAccessTraineeRecord, canAccessArchived, isCaOnlyRole, isAdmin, ADMIN_ROLES, requireRole } = require('../middleware/roles');
const { logAction } = require('../lib/audit');
const { fleetOrderError, normaliseCrewFleets } = require('../lib/fleetOrder');
const { PILOT_CLEARANCE_STAGES, CA_CLEARANCE_STAGES, isClearanceSigner } = require('../lib/clearance');
const { localDateString } = require('../lib/currency');
const { isFutureDate } = require('../lib/dates');
const { createCrewMemberRecord, FLEET_TO_AIRCRAFT_TYPE } = require('./crew');

const router = express.Router();

// Narrower than ADMIN_ROLES (which also includes Alternate) - only these
// three can flag a pilot trainee as a new hire, per the operator's explicit
// request. See newHire handling in POST / below and crew.js's
// newHireGraceActive, which is what this flag actually drives.
const NEW_HIRE_TOGGLE_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN'];

// Plain object shape (not the refined createSchema below) - updateSchema
// further down derives from this directly via .omit()/.partial(), which
// only exist on a ZodObject. Chaining .superRefine() onto createSchema
// itself would turn it into a ZodEffects wrapper without those methods and
// break that derivation (this crashed the server on boot - see the fixed
// commit).
const baseTraineeSchema = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  type: z.enum(['PILOT', 'CABIN_ATTENDANT']),
  role: z.enum(['CAPTAIN', 'FIRST_OFFICER', 'CABIN_ATTENDANT']),
  fleet: z.enum(['DASH_8', 'FOKKER_100', 'METRO_23', 'CA_DASH_8', 'CA_FOKKER_100']),
  phase: z.number().int().min(1).optional(),
  // Set when this trainee record represents an existing, already-qualified
  // crew member sent back into LOFT for a new fleet (e.g. Dash 8 -> Fokker
  // 100), rather than a brand-new hire - see /:id/promote-to-crew below,
  // which merges the new fleet into that crew member's record on
  // completion instead of creating a duplicate one.
  sourceCrewMemberId: z.string().uuid().optional(),
  // Which named syllabus (see syllabi.js) this trainee's Ground School/
  // LOFT Package come from - null/omitted means the fleet's standard one.
  // Fixed at creation, same as fleet.
  syllabusId: z.string().uuid().nullable().optional(),
  // Pilots only (per the operator's explicit request) - also creates a
  // linked crew profile straight away (see crew.js createCrewMemberRecord),
  // rather than waiting until Check to Line/promote-to-crew, and flags it
  // new_hire_pilot so Proficiency Check/Refresher Training don't show
  // overdue before they've had the chance to sit one (see crew.js
  // newHireGraceActive). Requires an ARN, same as crew creation does.
  newHire: z.boolean().optional(),
  arn: z.string().optional(),
});

// The newHire/arn coupling only matters at creation time (POST / is the
// only route that reads either field) - kept separate from
// baseTraineeSchema so PATCH's updateSchema below isn't forced through
// this same refinement for unrelated field edits.
const createSchema = baseTraineeSchema.superRefine((d, ctx) => {
  if (d.newHire && d.type !== 'PILOT') {
    ctx.addIssue({ code: 'custom', path: ['newHire'], message: 'New hire is only for pilot trainees' });
  }
  // Every brand-new trainee also gets a crew profile now (see POST /), and a
  // pilot's crew profile needs an ARN. A crew member sent back to LOFT already
  // has one, so only brand-new pilots are asked.
  if (d.type === 'PILOT' && !d.sourceCrewMemberId && !d.arn?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['arn'], message: 'ARN is required - the pilot is also added to the Crew tab' });
  }
});

async function withHours(trainee) {
  const { rows } = await pool.query(
    'SELECT COALESCE(SUM(hours), 0) AS total_hours FROM flights WHERE trainee_id = $1',
    [trainee.id],
  );
  return { ...trainee, totalHours: Number(rows[0].total_hours) };
}

async function findTrainee(id) {
  const { rows } = await pool.query('SELECT * FROM trainees WHERE id = $1', [id]);
  return rows[0] ? rowToCamel(rows[0]) : null;
}

router.use(requireAuth);

router.get('/', async (req, res) => {
  const includeArchived = req.query.archived === 'true';
  if (includeArchived && !canAccessArchived(req.user)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const conditions = ['archived = $1'];
  const params = [includeArchived];
  if (isCaOnlyRole(req.user)) {
    conditions.push(`type = $${params.length + 1}`);
    params.push('CABIN_ATTENDANT');
  }
  // A trainee's own login only ever sees their own record.
  if (req.user.role === 'TRAINEE') {
    conditions.push(`id = $${params.length + 1}`);
    params.push(req.user.trainee?.id || '00000000-0000-0000-0000-000000000000');
  }

  const { rows } = await pool.query(
    `SELECT * FROM trainees WHERE ${conditions.join(' AND ')} ORDER BY last_name ASC`,
    params,
  );
  // The same rule as opening a single record (fleet and pilot/cabin attendant).
  const trainees = rows.map(rowToCamel).filter((t) => canAccessTraineeRecord(req.user, t));
  const withTotals = await Promise.all(trainees.map(withHours));
  res.json(withTotals);
});

router.get('/:id', async (req, res) => {
  const trainee = await findTrainee(req.params.id);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecord(req.user, trainee)) return res.status(403).json({ error: 'Forbidden' });
  if (trainee.archived && !canAccessArchived(req.user)) return res.status(403).json({ error: 'Forbidden' });

  res.json(await withHours(trainee));
});

// Only HOTC, HOFO, Flight Ops Admin and Alternate can add a new trainee -
// no other staff role, per the operator's explicit rule.
router.post('/', requireRole(...ADMIN_ROLES), async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { firstName, lastName, type, role, fleet, phase, sourceCrewMemberId, syllabusId, newHire, arn } = parsed.data;

  if (newHire && !NEW_HIRE_TOGGLE_ROLES.includes(req.user.role)) {
    return res.status(403).json({ error: 'Only HOTC, HOFO and Flight Ops Admin can flag a new hire' });
  }

  let sameFleetCaptainUpgrade = false;
  if (sourceCrewMemberId) {
    const { rows: crewRows } = await pool.query('SELECT type, role, fleets, archived FROM crew_members WHERE id = $1', [sourceCrewMemberId]);
    if (crewRows.length === 0) return res.status(400).json({ error: 'Crew member not found' });
    if (crewRows[0].archived) return res.status(400).json({ error: 'This crew member is archived' });
    if (crewRows[0].type !== type) return res.status(400).json({ error: 'Crew member type does not match the selected trainee type' });
    // Already on this fleet - the only reason to send them back to LOFT for
    // it again is a same-fleet Captain upgrade (an existing First Officer
    // upgrading to Captain on the fleet they already hold), per the
    // operator's explicit request. Anyone else already on this fleet has
    // nothing to repeat training for.
    if (parsePgArray(crewRows[0].fleets).includes(fleet)) {
      if (type !== 'PILOT' || role !== 'CAPTAIN' || crewRows[0].role !== 'FIRST_OFFICER') {
        return res.status(400).json({ error: 'This crew member is already qualified on this fleet' });
      }
      sameFleetCaptainUpgrade = true;
    }
  }

  const { rows } = await pool.query(
    `INSERT INTO trainees (first_name, last_name, type, role, fleet, phase, source_crew_member_id, syllabus_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [firstName, lastName, type, role, fleet, phase || 1, sourceCrewMemberId || null, syllabusId || null],
  );
  const trainee = rowToCamel(rows[0]);

  // A Captain upgrade on a fleet the pilot is already type-rated on doesn't
  // need Ground School repeated - they already completed it as a First
  // Officer on this exact fleet, per the operator's explicit request.
  // Backfilled as already-complete (same pattern as migration 0086's
  // "already in training" backfill) so hasIncompleteGroundSchool doesn't
  // block their LOFT progression on a checklist that doesn't apply to them.
  if (sameFleetCaptainUpgrade) {
    await pool.query(
      `INSERT INTO ground_school_progress (trainee_id, ground_school_item_id, completed_at, signed_off_by_name)
       SELECT $1, gsi.id, now(), 'Not required - already completed as First Officer on this fleet'
       FROM ground_school_items gsi
       WHERE gsi.fleet = $2 AND gsi.syllabus_id IS NOT DISTINCT FROM $3
       ON CONFLICT (trainee_id, ground_school_item_id) DO NOTHING`,
      [trainee.id, fleet, syllabusId || null],
    );
    // Landing Assessment (SA_575, Fokker 100/Dash 8 only - see
    // TraineeDetail.jsx's LANDING_ASSESSMENT_FLEETS) doesn't apply either -
    // they've already demonstrated landing competency as a First Officer
    // on this fleet. Marked exempt (the same mechanism a genuine HOTC/HOFO
    // exemption decision uses) and completed immediately.
    if (['DASH_8', 'FOKKER_100'].includes(fleet)) {
      await pool.query(
        `INSERT INTO landing_assessment_forms (trainee_id, exempt, hotc_hofo_signature, completed_at)
         VALUES ($1, true, $2, now())
         ON CONFLICT (trainee_id) DO NOTHING`,
        [trainee.id, 'Not required - already completed as First Officer on this fleet'],
      );
    }
  }

  await logAction({
    userId: req.user.id, action: 'CREATE', targetTable: 'trainees', targetId: trainee.id,
    description: sameFleetCaptainUpgrade
      ? `Started ${trainee.firstName} ${trainee.lastName}'s Captain upgrade on ${fleet}`
      : sourceCrewMemberId
        ? `Sent ${trainee.firstName} ${trainee.lastName} back to LOFT for ${fleet}`
        : `Added trainee ${trainee.firstName} ${trainee.lastName}`,
  });

  // Every brand-new trainee (pilot or cabin attendant) is also put on the Crew
  // tab straight away, linked back via crew_members.trainee_id, through the
  // exact same INSERT path Crew's own "Quick add" form uses (see crew.js
  // createCrewMemberRecord) so the two never disagree on what a crew profile
  // needs. A crew member sent back to LOFT for a new fleet already has a crew
  // profile, so nothing is created for them. The new-hire flag only decides
  // whether the Proficiency Check/Refresher Training grace period applies
  // (pilots). Best effort: if this fails, the trainee record is still created;
  // an admin can add the crew profile by hand from the Crew tab instead.
  let crewMemberId = null;
  if (!sourceCrewMemberId) {
    try {
      const result = await createCrewMemberRecord({
        firstName, lastName, type, role, fleets: [fleet], arn: type === 'PILOT' ? arn : undefined, syllabusId, newHire: !!newHire, traineeId: trainee.id,
      }, req);
      if (result.member) crewMemberId = result.member.id;
    } catch (err) {
      // Swallow - the trainee record above already succeeded and is the
      // primary outcome of this request.
    }
  }

  res.status(201).json({ ...(await withHours(trainee)), crewMemberId });
});

const COLUMN_MAP = {
  firstName: 'first_name',
  lastName: 'last_name',
  type: 'type',
  role: 'role',
  fleet: 'fleet',
};

// `phase` is deliberately not patchable here - the only legitimate way a
// trainee's phase advances is by signing off every required item and
// completing the phase via POST /trainee/:traineeId/phase-completions/:phase/complete
// (syllabus.js), which enforces ground school + all required phase items
// first. Allowing it through this generic update would let anyone bypass
// that gate entirely - exactly the "phase 2 incomplete but advanced to
// phase 3" bug the operator flagged.
const updateSchema = baseTraineeSchema.omit({ phase: true }).partial();

// Editing a trainee's details (name, fleet, role) is an admin job - the screens
// never offer it to anyone else, and it used to be open to every signed-in role.
router.patch('/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  const trainee = await findTrainee(req.params.id);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecord(req.user, trainee)) return res.status(403).json({ error: 'Forbidden' });
  // Matches this file's own GET /:id - archived is admin-only, same as
  // every other write route on an archived record elsewhere in the app.
  if (trainee.archived && !canAccessArchived(req.user)) return res.status(403).json({ error: 'Forbidden' });

  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const entries = Object.entries(parsed.data);
  if (entries.length === 0) return res.json(await withHours(trainee));

  const setClauses = entries.map(([key], i) => `${COLUMN_MAP[key]} = $${i + 1}`);
  const values = entries.map(([, value]) => value);
  values.push(req.params.id);

  const { rows } = await pool.query(
    `UPDATE trainees SET ${setClauses.join(', ')} WHERE id = $${values.length} RETURNING *`,
    values,
  );
  await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'trainees', targetId: trainee.id });
  res.json(await withHours(rowToCamel(rows[0])));
});

// Once a trainee's Check to Line is complete, they can move onto the Crew
// roster (the ongoing recurrency-tracking system) without re-typing their
// name/fleet/role. For pilots, the CTL completion date becomes their fixed
// Line Check anniversary going forward.
router.post('/:id/promote-to-crew', async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Only HOTC, HOFO and Flight Ops Admin can add crew' });

  const trainee = await findTrainee(req.params.id);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecord(req.user, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const { rows: ctlRows } = await pool.query('SELECT * FROM check_to_line_forms WHERE trainee_id = $1', [trainee.id]);
  if (ctlRows.length === 0 || !ctlRows[0].completed_at) {
    return res.status(400).json({ error: 'Check to Line must be completed before adding this trainee to the Crew roster' });
  }
  const ctl = rowToCamel(ctlRows[0]);

  // A trainee sent back to LOFT for a new fleet (source_crew_member_id set -
  // see POST / above) already has a crew record - merge the new fleet into
  // it instead of creating a duplicate. Falls through to the normal
  // brand-new-hire path below if that record has since gone missing.
  let sourceCrew = null;
  if (trainee.sourceCrewMemberId) {
    const { rows: sourceRows } = await pool.query('SELECT * FROM crew_members WHERE id = $1', [trainee.sourceCrewMemberId]);
    if (sourceRows.length > 0) sourceCrew = rowToCamel(sourceRows[0]);
  }
  // A trainee added from the Trainees tab is put on the Crew tab straight away
  // (see POST / above), linked by crew_members.trainee_id - promote that
  // profile rather than creating a second one.
  let linkedCrew = null;
  if (!sourceCrew) {
    const { rows: linkedRows } = await pool.query('SELECT * FROM crew_members WHERE trainee_id = $1', [trainee.id]);
    if (linkedRows.length > 0) linkedCrew = rowToCamel(linkedRows[0]);
  }

  const client = await pool.connect();
  let crewMember;
  try {
    await client.query('BEGIN');
    let rows;
    if (sourceCrew) {
      // Pilots are stored under DASH_8/FOKKER_100/METRO_23 and cabin
      // attendants under CA_DASH_8/CA_FOKKER_100 (see fleetOrder.js's
      // normaliseCrewFleets) - merging through it means a crew record never
      // ends up mixing both conventions for the same fleet.
      const mergedFleets = normaliseCrewFleets(sourceCrew.type, [...parsePgArray(sourceCrew.fleets), trainee.fleet]);
      const fleetError = fleetOrderError(sourceCrew.type, mergedFleets);
      if (fleetError) throw Object.assign(new Error(fleetError), { status: 400 });
      // A same-fleet Captain upgrade (see POST / above) changes the crew
      // member's role, not their fleets - an FO upgrading to Captain on a
      // fleet they already hold gains no new fleet at all, just a new role.
      const roleChanged = trainee.role !== sourceCrew.role;
      // A passed Check to Line is operationally the start of a Line Check
      // cycle (per the operator) - true whether this is a brand-new crew
      // member (handled below) or an existing one returning to LOFT for a
      // fleet conversion, so this fresh CTL resets their anchor too, same
      // as a first-time one would.
      const setClauses = ['fleets = $1::fleet[]'];
      const params = [mergedFleets];
      if (roleChanged) { params.push(trainee.role); setClauses.push(`role = $${params.length}`); }
      // line_check_anchor_date is a DATE column - see currency.js's
      // localDateString for why the raw completed_at timestamp can't just
      // be passed straight through (Postgres would truncate it to a date
      // using the DB session's own timezone, not the operator's).
      if (trainee.type === 'PILOT') { params.push(localDateString(ctl.completedAt)); setClauses.push(`line_check_anchor_date = $${params.length}`); }
      params.push(sourceCrew.id);
      ({ rows } = await client.query(
        `UPDATE crew_members SET ${setClauses.join(', ')} WHERE id = $${params.length} RETURNING *`,
        params,
      ));
    } else if (linkedCrew) {
      // Already on the Crew tab - a pilot's Line Check anniversary starts from
      // this Check to Line; a cabin attendant's record is simply carried on.
      ({ rows } = trainee.type === 'PILOT'
        ? await client.query('UPDATE crew_members SET line_check_anchor_date = $2 WHERE id = $1 RETURNING *', [linkedCrew.id, localDateString(ctl.completedAt)])
        : await client.query('SELECT * FROM crew_members WHERE id = $1', [linkedCrew.id]));
    } else {
      ({ rows } = await client.query(
        `INSERT INTO crew_members (first_name, last_name, type, role, fleets, line_check_anchor_date)
         VALUES ($1, $2, $3, $4, $5::fleet[], $6) RETURNING *`,
        [
          trainee.firstName,
          trainee.lastName,
          trainee.type,
          trainee.role,
          normaliseCrewFleets(trainee.type, [trainee.fleet]),
          trainee.type === 'PILOT' ? localDateString(ctl.completedAt) : null,
        ],
      ));
    }
    // The trainee record becomes redundant once they're on the Crew roster -
    // archive it now rather than at Check to Line completion time, so the
    // trainee stays visible/active right up until this point.
    await client.query('UPDATE trainees SET archived = true, archived_at = now() WHERE id = $1', [trainee.id]);
    // Any clearance stages signed while they were still a trainee (ground
    // school/aircraft conversion, check to line) move over to the new crew
    // record too, so its Clearance tab shows the full history rather than
    // starting blank.
    await client.query(
      'UPDATE crew_clearances SET crew_member_id = $1, trainee_id = NULL WHERE trainee_id = $2',
      [rows[0].id, trainee.id],
    );
    // The Check to Line form is a different (fixed 6-item) checklist to the
    // recurring Line Check form on the Crew profile's own Check Forms tab
    // (SA 490/540), so its answers can't just be copied across item-for-item
    // - but the crew profile should still show a genuine completed Line
    // Check record from it (date/result/assessor), not rely solely on an
    // anchor date that never shows up as an actual form on file. Per the
    // operator's explicit request, file one now with the item checklist
    // left blank (matches how several other historical Line Checks already
    // on file were entered, before any of this session's item-matching work
    // existed) rather than fabricating item-level answers that were never
    // actually assessed against this specific checklist.
    const crewFullName = `${trainee.firstName} ${trainee.lastName}`;
    const lineCheckDetails = trainee.type === 'PILOT'
      ? {
        date: localDateString(ctl.completedAt), assessorId: ctl.assignedTo, assessor: ctl.assignedToName,
        assessorArn: ctl.assignedToArn, actype: FLEET_TO_AIRCRAFT_TYPE[trainee.fleet], comments: ctl.comments || '',
        results: {}, seatCheck: [],
        assessorSig: ctl.assessorSignature || ctl.assignedToName || null,
        candidateSig: ctl.candidateSignature || crewFullName,
      }
      : {
        name: crewFullName, date: localDateString(ctl.completedAt), assessorId: ctl.assignedTo, assessor: ctl.assignedToName,
        assessorArn: ctl.assignedToArn, actype: FLEET_TO_AIRCRAFT_TYPE[trainee.fleet], comments: ctl.comments || '',
        items: {}, serviceMode: null, nts: {},
        assessorSig: ctl.assessorSignature || ctl.assignedToName || null,
        candidateSig: ctl.candidateSignature || crewFullName,
      };
    // fleet stays null on the check row itself - the aircraft type lives in
    // details.actype instead, matching how PilotLineCheck.jsx/CaChecks.jsx's
    // own create-check calls never populate this top-level column either.
    const { rows: lineCheckRows } = await client.query(
      `INSERT INTO checks (crew_member_id, crew_member_name, check_type, applies_to, assigned_to, assigned_to_name, assigned_to_arn, assigned_to_role, details, result, score, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        rows[0].id, crewFullName, trainee.type === 'PILOT' ? 'PILOT_LINE_CHECK' : 'CABIN_ATTENDANT_LINE_CHECK',
        trainee.type, ctl.assignedTo, ctl.assignedToName, ctl.assignedToArn, ctl.assignedToRole,
        JSON.stringify(lineCheckDetails), ctl.overallResult, ctl.overallScore, ctl.completedAt,
      ],
    );
    await logAction({
      userId: req.user.id, action: 'CREATE', targetTable: 'checks', targetId: lineCheckRows[0].id,
      description: `Filed ${trainee.type === 'PILOT' ? 'Line Check' : 'Cabin Attendant Line Check'} for ${crewFullName} from their completed Check to Line`,
    });
    // The whole LOFT package (trainee record above, and this Check to Line
    // form) archives together once promotion is complete, per the
    // operator's explicit request - it stays visible/active right up until
    // this point, same reasoning as the trainee record above.
    await client.query('UPDATE check_to_line_forms SET archived = true, archived_at = now() WHERE trainee_id = $1', [trainee.id]);
    await client.query('COMMIT');
    crewMember = { ...rowToCamel(rows[0]), fleets: parsePgArray(rows[0].fleets) };
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.status === 400) return res.status(400).json({ error: err.message });
    throw err;
  } finally {
    client.release();
  }
  await logAction({
    userId: req.user.id, action: 'PROMOTE_TO_CREW', targetTable: 'crew_members', targetId: crewMember.id,
    description: sourceCrew
      ? (sourceCrew.role !== trainee.role
        ? `Upgraded ${crewMember.firstName} ${crewMember.lastName} to ${trainee.role} on ${trainee.fleet}`
        : `Added ${trainee.fleet} to ${crewMember.firstName} ${crewMember.lastName}'s crew record`)
      : `Promoted ${crewMember.firstName} ${crewMember.lastName} to the Crew roster`,
  });
  res.status(sourceCrew ? 200 : 201).json(crewMember);
});

// A trainee who withdraws or otherwise stops training needs a way out of
// the active list that isn't tied to Check to Line completion (the only
// other path to archived - see promote-to-crew above) - mirrors crew_members'
// own archive/unarchive pair.
router.post('/:id/archive', async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Only HOTC, HOFO and Flight Ops Admin can archive trainees' });
  const { rows } = await pool.query(
    'UPDATE trainees SET archived = true, archived_at = now() WHERE id = $1 RETURNING *',
    [req.params.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'ARCHIVE', targetTable: 'trainees', targetId: req.params.id,
    description: `Archived trainee ${rows[0].first_name} ${rows[0].last_name}`,
  });
  res.json(await withHours(rowToCamel(rows[0])));
});

router.post('/:id/unarchive', async (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: 'Only HOTC, HOFO and Flight Ops Admin can unarchive trainees' });
  const { rows } = await pool.query(
    'UPDATE trainees SET archived = false, archived_at = null WHERE id = $1 RETURNING *',
    [req.params.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({ userId: req.user.id, action: 'UNARCHIVE', targetTable: 'trainees', targetId: req.params.id });
  res.json(await withHours(rowToCamel(rows[0])));
});

// Clearance Form (SA 586 pilots / SA 539 cabin attendants) - a trainee
// reaches the first stage or two of this (aircraft conversion/ground
// school, then check to line) before they're even a crew member, so
// entries attach to the trainee directly rather than waiting for the
// separate "promote to crew" step. See crew.js's own /:id/clearances for
// the crew-side equivalent, and promote-to-crew above for how ownership
// transfers once a crew_members row exists.
router.get('/:id/clearances', async (req, res) => {
  const trainee = await findTrainee(req.params.id);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (!canAccessTraineeRecord(req.user, trainee)) return res.status(403).json({ error: 'Forbidden' });

  const { rows } = await pool.query(
    'SELECT * FROM crew_clearances WHERE trainee_id = $1 ORDER BY created_at ASC',
    [trainee.id],
  );
  res.json(rows.map(rowToCamel));
});

const clearanceSchema = z.object({
  stage: z.enum([...new Set([...PILOT_CLEARANCE_STAGES, ...CA_CLEARANCE_STAGES])]),
  details: z.record(z.string(), z.any()).optional(),
  // Lets an already-completed real-world sign-off be backdated when this
  // trainee's history is first entered into the system, instead of every
  // entry reading as signed "today" - optional, defaults to now().
  signedAt: z.string().optional(),
});

router.post('/:id/clearances', async (req, res) => {
  if (!isClearanceSigner(req.user)) return res.status(403).json({ error: 'Only HOTC and HOFO can sign the clearance form' });
  const trainee = await findTrainee(req.params.id);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (trainee.archived) return res.status(403).json({ error: 'This trainee is archived - unarchive them first to make changes' });

  const parsed = clearanceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const allowedStages = trainee.type === 'PILOT' ? PILOT_CLEARANCE_STAGES : CA_CLEARANCE_STAGES;
  if (!allowedStages.includes(parsed.data.stage)) return res.status(400).json({ error: 'Invalid stage for this trainee type' });
  const signedAt = parsed.data.signedAt ? new Date(parsed.data.signedAt) : new Date();
  if (Number.isNaN(signedAt.getTime()) || (parsed.data.signedAt && isFutureDate(parsed.data.signedAt))) {
    return res.status(400).json({ error: 'Signed date cannot be in the future' });
  }

  const { rows } = await pool.query(
    `INSERT INTO crew_clearances (trainee_id, stage, details, signed_by_name, signed_by_user_id, signed_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [trainee.id, parsed.data.stage, JSON.stringify(parsed.data.details || {}), req.user.name, req.user.id, signedAt],
  );
  await logAction({ userId: req.user.id, action: 'CREATE', targetTable: 'crew_clearances', targetId: rows[0].id });
  res.status(201).json(rowToCamel(rows[0]));
});

router.delete('/:id/clearances/:clearanceId', async (req, res) => {
  if (!isClearanceSigner(req.user)) return res.status(403).json({ error: 'Only HOTC and HOFO can sign the clearance form' });
  const trainee = await findTrainee(req.params.id);
  if (!trainee) return res.status(404).json({ error: 'Not found' });
  if (trainee.archived) return res.status(403).json({ error: 'This trainee is archived - unarchive them first to make changes' });
  const { rows } = await pool.query(
    'DELETE FROM crew_clearances WHERE id = $1 AND trainee_id = $2 RETURNING id',
    [req.params.clearanceId, req.params.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({ userId: req.user.id, action: 'DELETE', targetTable: 'crew_clearances', targetId: req.params.clearanceId });
  res.status(204).send();
});

module.exports = router;
