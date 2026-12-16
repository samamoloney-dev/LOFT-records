const express = require('express');
const { z } = require('zod');
const pool = require('../../db/pool');
const { rowToCamel } = require('../../db/serialize');
const { requireAuth } = require('../middleware/auth');
const { requireRole, ADMIN_ROLES, canAccessCertificates, isCaOnlyRole } = require('../middleware/roles');
const { logAction } = require('../lib/audit');
const { buildCertificatePdfBuffer } = require('../lib/certificate');
const { saveFile } = require('../lib/fileStore');
const { isRealDay } = require('../lib/plannedDates');

const router = express.Router();

// Admin-managed master checklist for the Certificate Generator (see
// frontend/src/pages/CertificateGenerator.jsx) - the operator's own
// Skippers paper certificate template's line items, editable here per the
// operator's explicit request to add/remove courses as required, rather
// than the fixed list this used to be (see 0110 migration). Managing this
// list stays ADMIN_ROLES-only (same as every other Syllabus tab section -
// see the per-route requireRole below), but reading it to actually
// generate a certificate is open to the broader canAccessCertificates
// group per the operator's explicit request.
router.use(requireAuth);

// Current crew a certificate can be made out to. Its own list because the Crew
// routes are admin-only, and more staff than that can issue certificates.
const PEOPLE_SQL = `
  SELECT cm.id, cm.type, COALESCE(u.name, cm.first_name || ' ' || cm.last_name) AS name
  FROM crew_members cm LEFT JOIN users u ON u.id = cm.user_id
  WHERE cm.archived = false`;

router.get('/people', async (req, res) => {
  if (!canAccessCertificates(req.user)) return res.status(403).json({ error: 'Forbidden' });
  const { rows } = await pool.query(`${PEOPLE_SQL} ORDER BY cm.last_name, cm.first_name`);
  res.json(isCaOnlyRole(req.user) ? rows.filter((p) => p.type === 'CABIN_ATTENDANT') : rows);
});

const day = z.string().refine(isRealDay, 'Not a real date');
const fileSchema = z.object({
  crewMemberId: z.string().uuid(),
  itemIds: z.array(z.string().uuid()).min(1),
  validFrom: day,
  validTo: day.nullable(),
  assessorName: z.string().max(120).optional(),
});

// Files a hand-made certificate on the crew member's Documents tab. It changes
// no dates: currency still comes from the checks and courses.
router.post('/file', async (req, res) => {
  if (!canAccessCertificates(req.user)) return res.status(403).json({ error: 'Forbidden' });
  const parsed = fileSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Choose a crew member, a course and the dates' });
  const d = parsed.data;

  const { rows: people } = await pool.query(`${PEOPLE_SQL} AND cm.id = $1`, [d.crewMemberId]);
  const person = people[0];
  if (!person || (isCaOnlyRole(req.user) && person.type !== 'CABIN_ATTENDANT')) {
    return res.status(404).json({ error: 'Crew member not found' });
  }
  const { rows: items } = await pool.query(
    'SELECT label FROM certificate_checklist_items WHERE id = ANY($1::uuid[]) ORDER BY sort_order, created_at',
    [d.itemIds],
  );
  if (items.length === 0) return res.status(400).json({ error: 'Choose a course' });

  const labels = items.map((i) => i.label);
  const name = labels.join(', ');
  const fileName = `${person.name} - Certificate.pdf`;
  const pdf = await buildCertificatePdfBuffer({
    name: person.name, items: labels, validFrom: d.validFrom, validTo: d.validTo, assessorName: d.assessorName,
  });
  const stored = await saveFile(`crew-documents/${person.id}`, fileName, `data:application/pdf;base64,${pdf.toString('base64')}`);
  const { rows } = await pool.query(
    `INSERT INTO crew_documents (crew_member_id, name, file_name, file_data, storage_key, uploaded_by_name)
     VALUES ($1, $2, $3, $4, $5, (SELECT name FROM users WHERE id = $6)) RETURNING id`,
    [person.id, name, fileName, stored.fileData, stored.storageKey, req.user.id],
  );
  // A newer copy of the same certificate replaces the older one (archived, kept).
  await pool.query(
    `UPDATE crew_documents SET archived = true, archived_at = now()
     WHERE crew_member_id = $1 AND archived = false AND id <> $2 AND name = $3 AND file_name = $4`,
    [person.id, rows[0].id, name, fileName],
  );
  await logAction({
    userId: req.user.id, action: 'CREATE', targetTable: 'crew_documents', targetId: rows[0].id,
    description: `Filed certificate "${name}" for ${person.name}`,
  });
  res.status(201).json({ id: rows[0].id, crewName: person.name });
});

router.get('/', async (req, res) => {
  if (!canAccessCertificates(req.user)) return res.status(403).json({ error: 'Forbidden' });
  const includeArchived = req.query.includeArchived === 'true';
  const { rows } = await pool.query(
    `SELECT * FROM certificate_checklist_items ${includeArchived ? '' : 'WHERE archived = false'} ORDER BY sort_order ASC, created_at ASC`,
  );
  res.json(rows.map(rowToCamel));
});

const createSchema = z.object({ label: z.string().min(1) });

router.post('/', requireRole(...ADMIN_ROLES), async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { rows: maxRows } = await pool.query('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM certificate_checklist_items');
  const { rows } = await pool.query(
    'INSERT INTO certificate_checklist_items (label, sort_order) VALUES ($1, $2) RETURNING *',
    [parsed.data.label, maxRows[0].next],
  );
  await logAction({
    userId: req.user.id, action: 'CREATE', targetTable: 'certificate_checklist_items', targetId: rows[0].id,
    description: `Added certificate checklist item "${rows[0].label}"`,
  });
  res.status(201).json(rowToCamel(rows[0]));
});

const updateSchema = z.object({
  label: z.string().min(1).optional(),
  archived: z.boolean().optional(),
});

router.patch('/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const entries = Object.entries(parsed.data);
  if (entries.length === 0) return res.status(400).json({ error: 'No fields to update' });

  const setClauses = entries.map(([key], i) => `${key === 'label' ? 'label' : 'archived'} = $${i + 1}`);
  const values = [...entries.map(([, value]) => value), req.params.id];

  const { rows } = await pool.query(
    `UPDATE certificate_checklist_items SET ${setClauses.join(', ')} WHERE id = $${values.length} RETURNING *`,
    values,
  );
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'UPDATE', targetTable: 'certificate_checklist_items', targetId: rows[0].id,
    description: `Updated certificate checklist item "${rows[0].label}"`,
  });
  res.json(rowToCamel(rows[0]));
});

// A hard delete - unlike a competency type, no crew data links to this
// (the certificate is a print-time snapshot, not stored anywhere), so
// there's nothing to cascade or lose by removing it outright. Archive is
// still offered as the non-destructive default in the UI.
router.delete('/:id', requireRole(...ADMIN_ROLES), async (req, res) => {
  const { rows } = await pool.query('DELETE FROM certificate_checklist_items WHERE id = $1 RETURNING label', [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
  await logAction({
    userId: req.user.id, action: 'DELETE', targetTable: 'certificate_checklist_items', targetId: req.params.id,
    description: `Deleted certificate checklist item "${rows[0].label}"`,
  });
  res.status(204).end();
});

module.exports = router;
