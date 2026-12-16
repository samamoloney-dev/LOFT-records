import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useOptimisticSave } from '../lib/optimisticSave';
import { useAuth } from '../context/AuthContext';
import { formatDate } from '../lib/format';
import { COMPETENCY_CHECK_ASSESSOR_ROLES } from '../lib/roles';
import { StaffCheckAssign } from '../components/StaffCheckAssign';
import { ArchiveButton } from '../components/ArchiveButton';
import { PrintButton } from '../components/PrintButton';
import { PinSignature } from '../components/PinSignature';
import { ReferenceDocIcon } from '../components/ReferenceDocIcon';
import { openPrintWindow } from '../lib/print';
import { buildGroundInstructorCheckHtml } from '../lib/printBuilders';
import { visibleCheckFormItems } from '../lib/checkFormItems';
import { sortNotCompletedFirst } from '../lib/sortChecks';
import { ReferenceDocLine } from '../components/ReferenceDocLine';
import { DateInput } from '../components/DateInput';

const COURSE_TITLES = ['Emergency procedures', 'PMI', 'Ground school'];

// Buffered locally, committed onBlur - a date input left fully controlled
// off the parent's value and firing onChange straight into an async PATCH
// doesn't work: the value prop stays bound to the (not-yet-updated) parent
// state while the request is in flight, so typing/picking a date visibly
// doesn't stick until the round trip completes. Same fix as
// PersonnelCompetencyCheckForm's own DateField.
function DateField({ value, disabled, onCommit }) {
  const [local, setLocal] = useState(value || '');
  useEffect(() => { setLocal(value || ''); }, [value]);
  return (
    <DateInput disabled={disabled} value={local} onChange={(e) => setLocal(e.target.value)} onBlur={() => onCommit(local)} />
  );
}

function ItemRow({ item, value, disabled, onChange }) {
  return (
    <div className="row" style={{ cursor: 'default' }}>
      <div style={{ flex: 1, fontSize: 13 }}>
        {item.description}
        <ReferenceDocIcon document={item.referenceDocument} name={item.referenceDocumentName} />
      </div>
      <div style={{ display: 'flex', gap: 4 }}>
        <button className={`tick-btn ${value === true ? 'active-pass' : ''}`} disabled={disabled} onClick={() => onChange(value === true ? undefined : true)}>Yes</button>
        <button className={`tick-btn ${value === false ? 'active-fail' : ''}`} disabled={disabled} onClick={() => onChange(value === false ? undefined : false)}>No</button>
      </div>
    </div>
  );
}

// SA_520 Flight Standards Personnel (Ground) Competency Check - a recurring
// (12-month) check on staff eligible to check/train Emergency Procedures
// (HOTC/HOFO/Flight Ops Admin/Examiner). Unlike the trainee check forms
// (CtlForm/LandingAssessmentForm), this is keyed to a staff member and has
// a history of past checks rather than a single record, since it must be
// renewed every year - see backend/src/routes/instructor-checks.js.
//
// Assessor and Date are entered once at the top and carried through to
// every field that needs them, instead of being retyped separately for
// the assessor's signature block and the instructor's signature block
// (previously three near-duplicate name fields and three near-duplicate
// date fields for what is really just two people and one observation).
const ADMIN_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE'];

export function GroundInstructorCheckForm({ userId, userName, onlyId }) {
  const { user } = useAuth();
  const [items, setItems] = useState([]);
  const [checks, setChecks] = useState([]);
  const [staff, setStaff] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [error, setError] = useState(null);

  // Matches the backend: whoever can assess may fill it in; admins open and assign.
  const canEdit = COMPETENCY_CHECK_ASSESSOR_ROLES.includes(user.role);
  const canAssign = !onlyId && ADMIN_ROLES.includes(user.role);
  const canCreate = !onlyId && (canEdit || canAssign);
  const [assignTo, setAssignTo] = useState(null);

  useEffect(() => {
    api.get('/api/check-form-items?formKey=GROUND_INSTRUCTOR_COMPETENCY&includeArchived=true').then(setItems).catch(() => {});
    api.get('/api/users/roster').then(setStaff).catch(() => {});
  }, []);

  function load() {
    api.get(`/api/instructor-checks?userId=${userId}`).then(setChecks).catch((e) => setError(e.message));
  }
  useEffect(load, [userId]);

  async function createCheck() {
    setError(null);
    try {
      const created = await api.post('/api/instructor-checks', { userId, ...(assignTo ? { assignedTo: assignTo } : {}) });
      setAssignTo(null);
      setChecks((cs) => [created, ...cs]);
      setOpenId(created.id);
    } catch (err) { setError(err.message); }
  }

  const optimisticSave = useOptimisticSave();
  async function save(id, patch) {
    setError(null);
    return optimisticSave({
      apply: () => setChecks((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c))),
      send: () => api.patch(`/api/instructor-checks/${id}`, patch),
      onServer: (updated) => setChecks((cs) => cs.map((c) => (c.id === id ? updated : c))),
      onError: (err) => { setError(err.message); load(); },
    });
  }

  function setLocal(id, patch) {
    setChecks((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }

  async function toggleItem(check, item, value) {
    const next = { ...check.items, [item.id]: check.items?.[item.id] === value ? undefined : value };
    await save(check.id, { items: next });
  }

  // Backdated to the check's own Date field (the day the observation
  // actually happened) rather than the moment "Complete" is clicked - the
  // same bug once corrupted a Cabin Attendant Line Check's due date (see
  // migration 0097_fix_tomazin_line_check_date.sql) when signing off
  // happened days after the check itself; nextDueRolling(completedAt)
  // would otherwise roll this GIC's next-due date from the wrong day.
  async function complete(check) {
    await save(check.id, { completedAt: check.dateOfObservation || new Date().toISOString() });
  }

  async function archiveCheck(check) {
    setError(null);
    try {
      const updated = await api.post(`/api/instructor-checks/${check.id}/archive`);
      setLocal(check.id, updated);
    } catch (err) { setError(err.message); }
  }

  async function unarchiveCheck(check) {
    setError(null);
    try {
      const updated = await api.post(`/api/instructor-checks/${check.id}/unarchive`);
      setLocal(check.id, updated);
    } catch (err) { setError(err.message); }
  }

  function onAssessorSigned(check, name, at) {
    save(check.id, name
      ? { assessorSignature: name, assessorPrintedName: name, assessorSignedDate: check.dateOfObservation || at.slice(0, 10) }
      : { assessorSignature: null });
  }

  function onInstructorSigned(check, name, at) {
    save(check.id, name
      ? { instructorSignature: name, instructorPrintedName: name, instructorSignedDate: check.dateOfObservation || at.slice(0, 10) }
      : { instructorSignature: null });
  }

  function printCheck(check) {
    openPrintWindow('Flight Standards Personnel (Ground) Competency Check', buildGroundInstructorCheckHtml(check, items, userName));
  }

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontWeight: 500 }}>Ground Instructor Competency Check</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {canAssign && <StaffCheckAssign staff={staff} candidateId={userId} value={assignTo} onChange={setAssignTo} />}
          {canCreate && <button className="btn" onClick={createCheck}>New check</button>}
        </div>
      </div>
      {checks.length === 0 && (
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>No checks recorded yet.</div>
      )}
      {sortNotCompletedFirst(onlyId ? checks.filter((c) => c.id === onlyId) : checks, (c) => c.dateOfObservation).map((check) => {
        const locked = !canEdit || !!check.completedAt;
        const open = openId === check.id;
        const visibleItems = visibleCheckFormItems(items, check.items);
        const allItemsAnswered = visibleItems.length > 0 && visibleItems.every((item) => check.items?.[item.id] !== undefined);
        const eligibleAssessors = staff.filter((s) => COMPETENCY_CHECK_ASSESSOR_ROLES.includes(s.role));
        return (
          <div key={check.id} className="card" style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 13 }}>
                {check.completedAt ? `Completed ${formatDate(check.completedAt)}` : 'In progress'}
                {check.courseTitle ? ` · ${check.courseTitle}` : ''}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                {(check.archived || check.completedAt) && <PrintButton onPrint={() => printCheck(check)} />}
                <ArchiveButton
                  archived={check.archived}
                  canArchive={!!check.completedAt}
                  onArchive={() => archiveCheck(check)}
                  onUnarchive={() => unarchiveCheck(check)}
                />
                <button onClick={() => setOpenId(open ? null : check.id)}>{open ? 'Close' : 'Open'}</button>
              </div>
            </div>

            {canAssign && !check.completedAt && (
              <div style={{ marginTop: 8 }}>
                <StaffCheckAssign staff={staff} candidateId={userId} value={check.assignedTo} onChange={(v) => save(check.id, { assignedTo: v })} />
              </div>
            )}

            {open && (
              <div style={{ marginTop: 8 }}>
                <ReferenceDocLine formKey="GROUND_INSTRUCTOR_COMPETENCY" />
                <div className="grid2">
                  <div className="field">
                    <label>Course Title</label>
                    <select
                      disabled={locked}
                      value={check.courseTitle || ''}
                      onChange={(e) => save(check.id, { courseTitle: e.target.value || null })}
                    >
                      <option value="">—</option>
                      {COURSE_TITLES.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label>Date</label>
                    <DateField
                      disabled={locked}
                      value={check.dateOfObservation ? check.dateOfObservation.slice(0, 10) : ''}
                      onCommit={(v) => save(check.id, { dateOfObservation: v })}
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Assessor</label>
                  <select
                    disabled={locked}
                    value={check.assessorId || ''}
                    onChange={(e) => save(check.id, { assessorId: e.target.value || null })}
                  >
                    <option value="">—</option>
                    {eligibleAssessors.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>

                {visibleItems.map((item) => (
                  <ItemRow key={item.id} item={item} value={check.items?.[item.id]} disabled={locked} onChange={(v) => toggleItem(check, item, v)} />
                ))}

                <div className="grid2" style={{ marginTop: 8 }}>
                  {check.assessorId ? (
                    <PinSignature
                      label="Assessor signature" personType="user" personId={check.assessorId}
                      signedName={check.assessorSignature} signedAt={check.assessorSignedDate}
                      disabled={locked} onSigned={(name, at) => onAssessorSigned(check, name, at)}
                    />
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Select an assessor above before signing.</div>
                  )}
                  <PinSignature
                    label="Instructor signature" personType="user" personId={userId}
                    signedName={check.instructorSignature} signedAt={check.instructorSignedDate}
                    disabled={locked} onSigned={(name, at) => onInstructorSigned(check, name, at)}
                  />
                </div>

                {canEdit && !check.completedAt && !allItemsAnswered && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 8 }}>
                    Every item above must be ticked before the check can be completed.
                  </div>
                )}
                {canEdit && !check.completedAt && (
                  <button className="primary" onClick={() => complete(check)} disabled={!allItemsAnswered} style={{ marginTop: 8 }}>Complete check</button>
                )}
              </div>
            )}
          </div>
        );
      })}
      {error && <div className="error-text">{error}</div>}
    </div>
  );
}
