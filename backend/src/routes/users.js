const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const pool = require('../../db/pool');
const { rowToCamel, parsePgArray } = require('../../db/serialize');
const { requireAuth } = require('../middleware/auth');
const { requireRole, ADMIN_ROLES, CHECK_ACCESS_TYPES, isGroundInstructorCheckEligible, PERSONNEL_AIR_COMPETENCY_ROLES, PERSONNEL_AIR_COMPETENCY_SECTION, TOP_ROLES_STORED, isTopRoleHolder } = require('../middleware/roles');
const { GROUND_INSTRUCTOR, FS_PERSONNEL_PILOT, FS_PERSONNEL_CABIN } = require('../lib/exportNames');
const { logAction } = require('../lib/audit');
const { nextDueRolling, statusFor, addMonths } = require('../lib/currency');

const router = express.Router();

const checkAccessSchema = z.array(z.enum(CHECK_ACCESS_TYPES)).optional();
const FLEET_VALUES = ['DASH_8', 'FOKKER_100', 'METRO_23', 'CA_DASH_8', 'CA_FOKKER_100'];
const fleetsSchema = z.array(z.enum(FLEET_VALUES)).optional();

const createSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(8),
  // TRAINEE stays valid here even though Staff.jsx no longer offers it when
  // creating a new account (see ROLES there) - existing trainee self-login
  // accounts (see canAcknowledgeFlight) still need to be editable without
  // this enum rejecting their current role.
  role: z.enum([
    'HOTC', 'HOFO', 'SAFETY_MANAGER', 'FLIGHT_OPS_ADMIN', 'ALTERNATE', 'EXAMINER',
    'TRAINING_CAPTAIN', 'CA_TRAINER', 'CA_CHECKER', 'CA_MANAGER', 'GROUND_INSTRUCTOR', 'CC', 'SIMULATOR_ONLY', 'TRAINEE',
  ]),
  fleets: fleetsSchema,
  arn: z.string().optional(),
  checkAccess: checkAccessSchema,
});

function serialize(row) {
  const u = rowToCamel(row);
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    fleets: parsePgArray(u.fleets),
    arn: u.arn,
    checkAccess: parsePgArray(u.checkAccess),
    createdAt: u.createdAt,
  };
}

// Ground Instructor Competency Check (SA_520) currency - only eligible
// staff (see isGroundInstructorCheckEligible) need this, computed the same
// way as EP/IPC/CA Line Check recurrency (365 days from the most recent
// completed check of that type).
async function withGroundInstructorCheck(user) {
  if (!isGroundInstructorCheckEligible(user)) return user;
  // Excludes archived checks - see crew.js's lastCompletedCheck for why an
  // archived one (superseded or manually archived) must never be treated
  // as current for due-date purposes. Same bug class, same fix.
  const { rows } = await pool.query(
    `SELECT completed_at FROM instructor_competency_checks
     WHERE user_id = $1 AND completed_at IS NOT NULL AND archived = false
     ORDER BY completed_at DESC LIMIT 1`,
    [user.id],
  );
  const completedDate = rows[0]?.completed_at || null;
  const dueDate = nextDueRolling(completedDate);
  return {
    ...user,
    groundInstructorCheck: { status: statusFor(dueDate), dueDate, completedDate },
  };
}

// Flight Standards Personnel (Air) Competency Check (SA_518) currency -
// only Training Captain/Check Captain/CA Trainer/CA Checker need this
// (Examiners are excluded, unlike the Ground Instructor Competency Check
// above) - renews every 24 months from the date on the most recent
// completed form.
async function withPersonnelAirCompetency(user) {
  if (!PERSONNEL_AIR_COMPETENCY_ROLES.includes(user.role)) return user;
  // Excludes archived checks - see crew.js's lastCompletedCheck for why an
  // archived one (superseded or manually archived) must never be treated
  // as current for due-date purposes. Same bug class, same fix.
  // The date that counts is the date written on the form (check_date), not
  // when the form was submitted (completed_at) - historical checks were keyed
  // in long after the fact. Expiry is 24 calendar months from it. A form with
  // no date, or an implausible one (a mistyped year), falls back to the
  // submission date so it still shows rather than breaking.
  const { rows } = await pool.query(
    `SELECT check_date, completed_at FROM personnel_competency_checks
     WHERE user_id = $1 AND completed_at IS NOT NULL AND archived = false
     ORDER BY check_date DESC NULLS LAST, completed_at DESC LIMIT 1`,
    [user.id],
  );
  const formDate = rows[0]?.check_date ? new Date(rows[0].check_date) : null;
  const formDateOk = formDate && formDate.getUTCFullYear() >= 2000 && formDate.getUTCFullYear() <= 2100;
  const completedDate = formDateOk ? formDate : (rows[0]?.completed_at || null);
  const dueDate = completedDate ? addMonths(new Date(completedDate), 24) : null;
  return {
    ...user,
    personnelAirCompetency: { status: statusFor(dueDate), dueDate, completedDate },
  };
}

router.use(requireAuth);

// Open to any authenticated staff member (not admin-only) - lets check forms
// offer a "pick the assessor from approved staff" dropdown without exposing
// email to everyone.
router.get('/roster', async (req, res) => {
  const { rows } = await pool.query('SELECT id, name, role, arn, check_access, fleets FROM users ORDER BY name ASC');
  res.json(rows.map(rowToCamel).map((u) => ({ ...u, checkAccess: parsePgArray(u.checkAccess), fleets: parsePgArray(u.fleets) })));
});

// The staff-level competencies for the Currency Overview CSV export - the
// Ground Instructor Competency Check and the Flight Standards Personnel
// Competency Check, held by the FS Staff members who need them (see
// withGroundInstructorCheck/withPersonnelAirCompetency above), under the
// exact names the rostering system expects.
router.get('/competency-export', requireRole(...ADMIN_ROLES), async (req, res) => {
  res.json(await competencyExportItems());
});

// FS Staff's own competency rows for the export (also read by the rostering
// API, which is why it is a function rather than living inside the route).
async function competencyExportItems() {
  const { rows } = await pool.query('SELECT * FROM users ORDER BY name ASC');
  const users = await Promise.all(
    rows.map(serialize).map(withGroundInstructorCheck).map((p) => p.then(withPersonnelAirCompetency)),
  );
  // A staff member who is also on the Crew roster is the same person in the
  // export - their ARN, fleets and Pilot/Cabin Attendant type come from the
  // crew record so every row for them carries identical identifying details
  // (the staff record's own ARN can differ or be blank).
  const { rows: crewRows } = await pool.query(
    'SELECT user_id, arn, type, fleets FROM crew_members WHERE user_id IS NOT NULL AND archived = false',
  );
  const crewByUser = new Map(crewRows.map((c) => [c.user_id, c]));
  const CABIN_STAFF_ROLES = ['CA_TRAINER', 'CA_CHECKER', 'CA_MANAGER'];
  const items = [];
  for (const u of users) {
    const crew = crewByUser.get(u.id);
    const base = {
      userId: u.id,
      name: u.name,
      arn: crew ? crew.arn : u.arn,
      role: u.role,
      crewType: crew ? crew.type : (CABIN_STAFF_ROLES.includes(u.role) ? 'CABIN_ATTENDANT' : 'PILOT'),
      fleets: crew ? parsePgArray(crew.fleets) : u.fleets,
    };
    const entries = [];
    if (u.groundInstructorCheck) entries.push([GROUND_INSTRUCTOR, u.groundInstructorCheck]);
    if (u.personnelAirCompetency) {
      const isPilotSide = String(PERSONNEL_AIR_COMPETENCY_SECTION[u.role] || '').endsWith('PILOT');
      entries.push([isPilotSide ? FS_PERSONNEL_PILOT : FS_PERSONNEL_CABIN, u.personnelAirCompetency]);
    }
    for (const [item, info] of entries) {
      items.push({
        ...base,
        item,
        completedDate: info.completedDate,
        dueDate: info.dueDate,
        status: info.completedDate ? info.status : 'not_completed',
      });
    }
  }
  return items;
}

router.get('/', requireRole(...ADMIN_ROLES), async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM users ORDER BY name ASC');
  const users = await Promise.all(
    rows.map(serialize).map(withGroundInstructorCheck).map((p) => p.then(withPersonnelAirCompetency)),
  );
  res.json(users);
});

router.post('/', requireRole(...ADMIN_ROLES), async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { name, email, password, role, fleets, arn, checkAccess } = parsed.data;
  // Only HOTC/HOFO can create another HOTC, HOFO or Safety Manager account.
  if (TOP_ROLES_STORED.includes(role) && !isTopRoleHolder(req.user)) {
    return res.status(403).json({ error: 'Only HOTC or HOFO can create a HOTC, HOFO or Safety Manager account' });
  }
  // Flight Ops Admin is administrative only and can never actually check
  // anyone (per the operator's explicit rule, enforced elsewhere via
  // checks.js's canAccessCheckType/CHECK_ROLES) - the Staff form's own
  // dropdown doesn't offer this role a checkAccess tick, but nothing
  // server-side stopped one being sent directly, so belt-and-suspenders it.
  const effectiveCheckAccess = ['FLIGHT_OPS_ADMIN', 'SAFETY_MANAGER'].includes(role) ? [] : (checkAccess || []);
  const passwordHash = await bcrypt.hash(password, 10);
  const { rows } = await pool.query(
    `INSERT INTO users (name, email, password_hash, role, fleets, arn, check_access)
     VALUES ($1, $2, $3, $4, $5::fleet[], $6, $7::check_access_type[]) RETURNING *`,
    [name, email, passwordHash, role, fleets || [], arn || null, effectiveCheckAccess],
  );
  const user = rows[0];
  await logAction({ userId: req.user.id, action: 'CREATE', targetTable: 'users', targetId: user.id });
  res.status(201).json(serialize(user));
});

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().trim().email().optional(),
  // TRAINEE stays valid here too, same reason as createSchema above.
  role: z.enum([
    'HOTC', 'HOFO', 'SAFETY_MANAGER', 'FLIGHT_OPS_ADMIN', 'ALTERNATE', 'EXAMINER',
    'TRAINING_CAPTAIN', 'CA_TRAINER', 'CA_CHECKER', 'CA_MANAGER', 'GROUND_INSTRUCTOR', 'CC', 'SIMULATOR_ONLY', 'TRAINEE',
  ]).optional(),
  fleets: fleetsSchema,
  arn: z.string().optional(),
  checkAccess: checkAccessSchema,
});

const COLUMN_MAP = { name: 'name', email: 'email', role: 'role', fleets: 'fleets', arn: 'arn', checkAccess: 'check_access' };
const CAST_MAP = { checkAccess: '::check_access_type[]', fleets: '::fleet[]' };

router.patch('/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  // Flight Ops Admin is administrative only and can never actually check
  // anyone (see the matching guard on POST / above) - resolve whichever
  // role will actually be in effect after this PATCH (the one being set
  // now, or else whatever's already on file) before deciding whether a
  // checkAccess tick is allowed to stick.
  if (parsed.data.checkAccess && parsed.data.checkAccess.length > 0) {
    const effectiveRole = parsed.data.role
      || (await pool.query('SELECT role FROM users WHERE id = $1', [req.params.id])).rows[0]?.role;
    if (['FLIGHT_OPS_ADMIN', 'SAFETY_MANAGER'].includes(effectiveRole)) parsed.data.checkAccess = [];
  }

  // Changing a role to, or away from, HOTC/HOFO/Safety Manager is for HOTC/HOFO
  // only - an Alternate or Flight Ops Admin cannot promote anyone (themselves
  // included) or demote the people above them.
  if (parsed.data.role !== undefined && !isTopRoleHolder(req.user)) {
    const { rows: current } = await pool.query('SELECT role FROM users WHERE id = $1', [req.params.id]);
    if (TOP_ROLES_STORED.includes(parsed.data.role) || TOP_ROLES_STORED.includes(current[0]?.role)) {
      return res.status(403).json({ error: 'Only HOTC or HOFO can give, change or remove the HOTC, HOFO and Safety Manager roles' });
    }
  }

  // Same rule as roles: only HOTC/HOFO change the email on a HOTC, HOFO or
  // Safety Manager account.
  if (parsed.data.email !== undefined && !isTopRoleHolder(req.user)) {
    const { rows: current } = await pool.query('SELECT role FROM users WHERE id = $1', [req.params.id]);
    if (TOP_ROLES_STORED.includes(current[0]?.role)) {
      return res.status(403).json({ error: 'Only HOTC or HOFO can change the email on a HOTC, HOFO or Safety Manager account' });
    }
  }
  if (parsed.data.email !== undefined) {
    const { rows: taken } = await pool.query('SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2', [parsed.data.email, req.params.id]);
    if (taken.length > 0) return res.status(409).json({ error: 'Another staff member already uses that email' });
  }

  const entries = Object.entries(parsed.data);
  if (entries.length === 0) return res.status(400).json({ error: 'No fields to update' });

  const setClauses = entries.map(([key], i) => `${COLUMN_MAP[key]} = $${i + 1}${CAST_MAP[key] || ''}`);
  const values = entries.map(([, value]) => value);
  values.push(req.params.id);

  const { rows } = await pool.query(
    `UPDATE users SET ${setClauses.join(', ')} WHERE id = $${values.length} RETURNING *`,
    values,
  );
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });

  await logAction({ userId: req.user.id, action: 'UPDATE', targetTable: 'users', targetId: req.params.id });
  res.json(serialize(rows[0]));
});

// Redundancy for a forgotten password - self-service change-password (see
// auth.js) requires knowing the current one, so this is the actual
// recovery path. Deliberately narrower than ADMIN_ROLES - only HOTC, HOFO
// and Flight Ops Admin (not Alternate), same reset-role set used for the
// signature PIN reset (see signatures.js PIN_RESET_ROLES).
const PASSWORD_RESET_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN'];
const resetPasswordSchema = z.object({ newPassword: z.string().min(8) });

router.post('/:id/reset-password', requireRole(...PASSWORD_RESET_ROLES), async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  // Resetting a HOTC/HOFO/Safety Manager password would be taking over that
  // account, so only HOTC/HOFO may do it (Flight Ops Admin can reset everyone else).
  const { rows: target } = await pool.query('SELECT role FROM users WHERE id = $1', [req.params.id]);
  if (target[0] && TOP_ROLES_STORED.includes(target[0].role) && !isTopRoleHolder(req.user)) {
    return res.status(403).json({ error: 'Only HOTC or HOFO can reset the password of a HOTC, HOFO or Safety Manager account' });
  }
  const passwordHash = await bcrypt.hash(parsed.data.newPassword, 10);
  const { rows } = await pool.query(
    'UPDATE users SET password_hash = $1 WHERE id = $2 RETURNING id, name',
    [passwordHash, req.params.id],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });

  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'users', targetId: rows[0].id,
    description: `Reset ${rows[0].name}'s password`,
  });
  res.json({ reset: true, name: rows[0].name });
});

router.delete('/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: 'You cannot delete your own account' });
  }
  const { rows: target } = await pool.query('SELECT role FROM users WHERE id = $1', [req.params.id]);
  if (target[0] && TOP_ROLES_STORED.includes(target[0].role)) {
    if (!isTopRoleHolder(req.user)) {
      return res.status(403).json({ error: 'Only HOTC or HOFO can delete a HOTC, HOFO or Safety Manager account' });
    }
    // Never leave the system with no HOTC.
    if (target[0].role === 'HOTC') {
      const { rows: others } = await pool.query(`SELECT 1 FROM users WHERE role = 'HOTC' AND id <> $1 LIMIT 1`, [req.params.id]);
      if (others.length === 0) return res.status(400).json({ error: 'This is the only HOTC account - make someone else HOTC before deleting it' });
    }
  }
  try {
    const { rowCount } = await pool.query('DELETE FROM users WHERE id = $1', [req.params.id]);
    if (rowCount === 0) return res.status(404).json({ error: 'Not found' });
  } catch (err) {
    // Foreign key violation - the only relationship left that still blocks
    // deletion is a trainee account linked to this staff member (their name
    // on flights/checks/sign-offs is snapshotted separately and survives).
    if (err.code === '23503') {
      return res.status(409).json({ error: 'Cannot delete this staff member - there is a trainee account linked to them. Remove that link first.' });
    }
    throw err;
  }
  await logAction({ userId: req.user.id, action: 'DELETE', targetTable: 'users', targetId: req.params.id });
  res.status(204).end();
});

module.exports = router;
module.exports.competencyExportItems = competencyExportItems;
