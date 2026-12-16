import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { AssignedToPicker } from '../components/AssignedToPicker';
import { AssessorPicker } from '../components/AssessorPicker';
import { CrewMemberPicker } from '../components/CrewMemberPicker';
import { PinSignature } from '../components/PinSignature';
import { ArchiveButton } from '../components/ArchiveButton';
import { DeleteButton } from '../components/DeleteButton';
import { PrintButton } from '../components/PrintButton';
import { ReferenceDocIcon } from '../components/ReferenceDocIcon';
import { openPrintWindow } from '../lib/print';
import { buildCaLineCheckHtml } from '../lib/printBuilders';
import { formatUserRole, formatDate } from '../lib/format';
import { visibleCheckFormItems } from '../lib/checkFormItems';
import { sortNotCompletedFirst } from '../lib/sortChecks';
import { ReferenceDocLine } from '../components/ReferenceDocLine';
import { useOptimisticSave } from '../lib/optimisticSave';
import { DateInput } from '../components/DateInput';
import { CheckDateAmend } from '../components/CheckDateAmend';
import { canAmendCheckDate } from '../lib/roles';

// Cabin attendants only ever fly Fokker 100 or Dash 8 - Metro 23 is a
// pilot-only fleet (there's no CA_METRO), so it never belongs in this list.
const AIRCRAFT_TYPES = ['Fokker 100', 'Dash 8'];

// A cabin attendant's own crew-profile fleet tick is the plain DASH_8/
// FOKKER_100 value (same as a pilot's), but the checking staff who are
// actually eligible to conduct this form (CA_CHECKER/CA_MANAGER) have their
// own fleet ticks recorded as CA_DASH_8/CA_FOKKER_100 (see FsStaff.jsx's
// FleetAccessPicker comment - that CA_-prefixed naming exists specifically
// so a CA Checker/Manager's fleet tick can never accidentally match a
// pilot's Line Check). isEligibleForCheck does an exact fleet match, so
// without translating here, no Cabin Checker/Manager was ever found
// eligible for this form - only a pilot Check Captain who happened to hold
// the plain fleet value ever matched, which is exactly backwards.
function toCaFleet(fleet) {
  return fleet === 'DASH_8' ? 'CA_DASH_8' : fleet === 'FOKKER_100' ? 'CA_FOKKER_100' : fleet;
}

const emptyDetails = () => ({ name: '', date: '', assessorId: '', assessor: '', assessorArn: '', actype: '', items: {}, serviceMode: null, nts: {}, comments: '', assessorSig: '', candidateSig: '' });
const emptyNewForm = () => ({ ...emptyDetails(), assignedTo: '' });
// Only HOTC, HOFO, Flight Ops Admin and Alternate can add a new check
// record - mirrors backend/src/routes/checks.js POST /.
const ADMIN_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE'];

// crewMemberId/crewMemberName scope this to one Crew roster member's own
// recurring Line Checks (see CrewDetail.jsx) instead of the free-text list
// used for ad-hoc/initial-training checks.
export function CaChecks({ archived = false, crewMemberId, crewMemberName, fleet, crewArchived = false }) {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user.role);
  const [checks, setChecks] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [newForm, setNewForm] = useState(() => ({ ...emptyNewForm(), name: crewMemberName || '' }));
  const [error, setError] = useState(null);
  const [crewOptions, setCrewOptions] = useState([]);
  // The item list (and NTS markers) are editable from the Syllabus tab
  // (see check-form-items.js) rather than fixed in source - results are
  // keyed by each item's id instead of its position in the list.
  const [caItems, setCaItems] = useState([]);
  const [ntsMarkers, setNtsMarkers] = useState([]);
  useEffect(() => {
    api.get('/api/check-form-items?formKey=CABIN_ATTENDANT_LINE_CHECK&includeArchived=true').then((items) => {
      setCaItems(items.filter((i) => i.kind === 'tick'));
      setNtsMarkers(items.filter((i) => i.kind === 'score_code'));
    }).catch(() => {});
  }, []);

  function load() {
    api.get(`/api/checks?checkType=CABIN_ATTENDANT_LINE_CHECK&archived=${archived}${crewMemberId ? `&crewMemberId=${crewMemberId}` : ''}`).then(setChecks).catch((e) => setError(e.message));
  }
  useEffect(load, [archived, crewMemberId]);
  useEffect(() => {
    if (crewMemberId) return;
    api.get('/api/crew?type=CABIN_ATTENDANT').then(setCrewOptions).catch(() => {});
  }, [crewMemberId]);

  const selected = checks.find((c) => c.id === selectedId);

  async function createCheck(e) {
    e.preventDefault();
    setError(null);
    if (!newForm.name.trim()) return;
    try {
      const { assignedTo, linkedCrewMemberId, ...details } = newForm;
      const nameMatch = !linkedCrewMemberId && crewOptions.find((m) => m.name.trim().toLowerCase() === newForm.name.trim().toLowerCase());
      await api.post('/api/checks', { checkType: 'CABIN_ATTENDANT_LINE_CHECK', appliesTo: 'CABIN_ATTENDANT', assignedTo: assignedTo || undefined, crewMemberId: crewMemberId || linkedCrewMemberId || nameMatch?.id || undefined, details });
      setCreating(false);
      setNewForm({ ...emptyNewForm(), name: crewMemberName || '' });
      load();
    } catch (err) { setError(err.message); }
  }

  const optimisticSave = useOptimisticSave();
  async function patchDetails(check, patch) {
    setError(null);
    const details = { ...check.details, ...patch };
    return optimisticSave({
      apply: () => setChecks((cs) => cs.map((c) => (c.id === check.id ? { ...c, details } : c))),
      send: () => api.patch(`/api/checks/${check.id}`, { details }),
      onServer: (updated) => setChecks((cs) => cs.map((c) => (c.id === updated.id ? updated : c))),
      onError: (err) => { setError(err.message); load(); },
    });
  }

  // completedAt drives the next-expiry calculation (crew.js), so it must
  // reflect the date the check was actually conducted (details.date) - not
  // whatever moment the result happened to get signed off, which can be
  // days later and would otherwise push the next due date out incorrectly.
  async function setResult(check, result) {
    setError(null);
    try {
      const updated = await api.patch(`/api/checks/${check.id}`, { result, completedAt: check.details?.date || new Date().toISOString() });
      setChecks((cs) => cs.map((c) => (c.id === updated.id ? updated : c)));
    } catch (err) { setError(err.message); }
  }

  async function reassign(check, staffMember) {
    setError(null);
    try {
      const updated = await api.patch(`/api/checks/${check.id}`, {
        assignedTo: staffMember?.id || null,
        details: {
          ...check.details,
          assessorId: staffMember?.id || check.details?.assessorId,
          assessor: staffMember?.name || check.details?.assessor,
          assessorArn: staffMember?.arn || check.details?.assessorArn,
        },
      });
      setChecks((cs) => cs.map((c) => (c.id === updated.id ? updated : c)));
    } catch (err) { setError(err.message); }
  }

  function setAssessor(staffMember, apply) {
    apply({ assessorId: staffMember?.id || '', assessor: staffMember?.name || '', assessorArn: staffMember?.arn || '' });
  }

  async function archiveCheck(check) {
    setError(null);
    try { await api.post(`/api/checks/${check.id}/archive`); setSelectedId(null); load(); }
    catch (err) { setError(err.message); }
  }

  async function unarchiveCheck(check) {
    setError(null);
    try { await api.post(`/api/checks/${check.id}/unarchive`); setSelectedId(null); load(); }
    catch (err) { setError(err.message); }
  }

  async function deleteCheck(check) {
    setError(null);
    try { await api.delete(`/api/checks/${check.id}`); setSelectedId(null); load(); }
    catch (err) { setError(err.message); }
  }

  function printCheck(check) {
    openPrintWindow(`CA Line Check - ${check.details?.name || ''}`, buildCaLineCheckHtml(check, caItems, ntsMarkers));
  }

  if (selected) {
    const d = selected.details || {};
    const visibleCaItems = visibleCheckFormItems(caItems, d.items);
    const visibleNtsMarkers = ntsMarkers.filter((m) => !m.archived || d.nts?.[`score-${m.id}`] !== undefined || d.nts?.[`code-${m.id}`] !== undefined);
    const allItemsAnswered = visibleCaItems.length > 0 && visibleCaItems.every((item) => d.items?.[item.id] !== undefined);
    return (
      <div>
        <div className="toolbar record-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
          <button onClick={() => setSelectedId(null)}>← Back</button>
          <div style={{ display: 'flex', gap: 6 }}>
            {(selected.archived || selected.completedAt) && <PrintButton onPrint={() => printCheck(selected)} />}
            <ArchiveButton
              archived={selected.archived}
              canArchive={!!selected.result}
              onArchive={() => archiveCheck(selected)}
              onUnarchive={() => unarchiveCheck(selected)}
            />
            <DeleteButton archived={selected.archived} onDelete={() => deleteCheck(selected)} />
          </div>
        </div>
        <div className="card">
          <div style={{ fontSize: 16, fontWeight: 500, marginBottom: 8 }}>{d.name} — Cabin Attendant Line Check</div>
          <div className="grid2">
            <div className="field">
              <label>Aircraft type</label>
              <select disabled={!!selected.completedAt} value={d.actype || ''} onChange={(e) => patchDetails(selected, { actype: e.target.value })}>
                <option value="">—</option>
                {AIRCRAFT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Date check conducted</label>
              {/* Was a controlled input saving straight to the server on every
                  onChange - typing a year digit by digit fires onChange on
                  every keystroke, including intermediate states the browser
                  reports as empty before the year is fully typed, and the
                  round-trip reset this field mid-type (see DocumentsTab's
                  identical fix in CrewDetail.jsx). This sits inside a
                  conditional render (`if (selected)` above), so a local
                  useState buffer isn't available here without restructuring
                  the component - defaultValue + onBlur (uncontrolled, only
                  committed once editing is done) fixes it without that.
                  key={selected.id} forces a fresh mount (and fresh
                  defaultValue) when switching to a different check. */}
              {/* HOTC, HOFO and Flight Ops Admin change it with "Amend the form
                  date" below, and once they have, the date is held - an ordinary
                  save can no longer change it (see CheckDateAmend.jsx). */}
              <DateInput
                disabled={!!selected.completedAt || canAmendCheckDate(user) || !!d.dateAmended} defaultValue={d.date || ''} key={`${selected.id}-${d.date || ''}`}
                onBlur={(e) => { if (e.target.value !== (d.date || '')) patchDetails(selected, { date: e.target.value }); }}
              />
            </div>
          </div>
        </div>

        <CheckDateAmend check={selected} setChecks={setChecks} />
        <ReferenceDocLine formKey="CABIN_ATTENDANT_LINE_CHECK" />
        <div className="card">
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 6 }}>
            {selected.assignedToName ? `${selected.assignedToRole ? formatUserRole(selected.assignedToRole) : 'Assigned to'} ${selected.assignedToName}${selected.assignedToArn ? ` · ARN ${selected.assignedToArn}` : ''}` : 'Unassigned'}
          </div>
          <AssignedToPicker value={selected.assignedTo} accessType="LINE_CHECK" fleet={toCaFleet(fleet)} onAssign={(s) => reassign(selected, s)} />
        </div>

        <div className="card">
          <div className="section-tag" style={{ fontWeight: 500, marginBottom: 8 }}>ASSESSMENT</div>
          {visibleCaItems.map((item) => (
            <div key={item.id} className="row" style={{ cursor: 'default', flexDirection: 'column', alignItems: 'stretch' }}>
              <div style={{ display: 'flex', alignItems: 'center' }}>
                <div style={{ flex: 1, fontSize: 13 }}>
                  {item.description}
                  <ReferenceDocIcon document={item.referenceDocument} name={item.referenceDocumentName} />
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  {['S', 'X', 'N'].map((v) => (
                    <button
                      key={v}
                      disabled={!!selected.completedAt}
                      className={`tick-btn ${d.items?.[item.id] === v ? (v === 'X' ? 'active-fail' : 'active-pass') : ''}`}
                      onClick={() => patchDetails(selected, { items: { ...d.items, [item.id]: d.items?.[item.id] === v ? undefined : v } })}
                    >{v === 'S' ? '✓' : v === 'X' ? '✗' : 'N/A'}</button>
                  ))}
                </div>
              </div>
              {item.description === 'In-Flight Service' && (
                <div style={{ display: 'flex', gap: 16, marginTop: 6, fontSize: 12 }}>
                  <label style={{ display: 'flex', gap: 5, alignItems: 'center', cursor: 'pointer' }}>
                    <input type="radio" disabled={!!selected.completedAt} checked={d.serviceMode === 'demo'} onChange={() => patchDetails(selected, { serviceMode: 'demo' })} /> Demonstrated
                  </label>
                  <label style={{ display: 'flex', gap: 5, alignItems: 'center', cursor: 'pointer' }}>
                    <input type="radio" disabled={!!selected.completedAt} checked={d.serviceMode === 'desc'} onChange={() => patchDetails(selected, { serviceMode: 'desc' })} /> Described
                  </label>
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="card">
          <div style={{ fontWeight: 500, marginBottom: 8 }}>NON TECHNICAL SKILL ASSESSMENT</div>
          <div className="grid2">
            {visibleNtsMarkers.map((m) => (
              <div key={m.id} style={{ padding: '6px 0' }}>
                <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 4 }}>{m.description}</div>
                <div className="grid2" style={{ gap: 6 }}>
                  <div className="field" style={{ margin: 0 }}>
                    <label>Score</label>
                    <input defaultValue={d.nts?.[`score-${m.id}`] || ''} disabled={!!selected.completedAt} onBlur={(e) => patchDetails(selected, { nts: { ...d.nts, [`score-${m.id}`]: e.target.value } })} />
                  </div>
                  <div className="field" style={{ margin: 0 }}>
                    <label>Code</label>
                    <input defaultValue={d.nts?.[`code-${m.id}`] || ''} disabled={!!selected.completedAt} onBlur={(e) => patchDetails(selected, { nts: { ...d.nts, [`code-${m.id}`]: e.target.value } })} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="field">
            <label>Comments</label>
            <textarea defaultValue={d.comments} disabled={!!selected.completedAt} onBlur={(e) => patchDetails(selected, { comments: e.target.value })} style={{ minHeight: 70 }} />
          </div>
          <AssessorPicker value={d.assessorId} accessType="LINE_CHECK" fleet={toCaFleet(fleet)} disabled={!!selected.completedAt} onSelect={(s) => setAssessor(s, (patch) => patchDetails(selected, patch))} />
          <div className="grid2">
            {selected.assignedTo ? (
              <PinSignature
                label="Assessor signature" personType="user" personId={selected.assignedTo}
                signedName={d.assessorSig} signedAt={d.assessorSigAt} disabled={!!selected.completedAt}
                onSigned={(name, at) => patchDetails(selected, { assessorSig: name, assessorSigAt: at })}
              />
            ) : (
              <div className="field"><label>Assessor signature</label><input defaultValue={d.assessorSig} disabled={!!selected.completedAt} onBlur={(e) => patchDetails(selected, { assessorSig: e.target.value })} /></div>
            )}
            {selected.crewMemberId ? (
              <PinSignature
                label="Candidate signature" personType="crewMember" personId={selected.crewMemberId}
                signedName={d.candidateSig} signedAt={d.candidateSigAt} disabled={!!selected.completedAt}
                onSigned={(name, at) => patchDetails(selected, { candidateSig: name, candidateSigAt: at })}
              />
            ) : (
              <div className="field"><label>Candidate signature</label><input defaultValue={d.candidateSig} disabled={!!selected.completedAt} onBlur={(e) => patchDetails(selected, { candidateSig: e.target.value })} /></div>
            )}
          </div>
        </div>

        {!selected.completedAt && (
          <div className="card" style={{ background: 'var(--bg-warning)', color: 'var(--text-warning)', fontSize: 12 }}>
            DO NOT SELECT UNTIL ALL THE FORM HAS BEEN COMPLETED. SELECTING THIS WILL LOCK THE FORM.
          </div>
        )}
        {!selected.completedAt && !allItemsAnswered && (
          <div className="card" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Every item above must be ticked before the overall assessment can be set.
          </div>
        )}
        <div className="card">
          <div className="grid2">
            <div className="field">
              <label>Overall score (1–5)</label>
              <input type="number" min="1" max="5" disabled={!!selected.completedAt} defaultValue={selected.score || ''} onBlur={(e) => api.patch(`/api/checks/${selected.id}`, { score: Number(e.target.value) || null }).then(load)} />
            </div>
            <div className="field">
              <label>Overall assessment</label>
              <select disabled={!!selected.completedAt || !allItemsAnswered} value={selected.result || ''} onChange={(e) => setResult(selected, e.target.value || null)}>
                <option value="">—</option>
                <option value="PASS">PASS</option>
                <option value="FAIL">FAIL</option>
              </select>
            </div>
          </div>
        </div>
        {error && <div className="error-text">{error}</div>}
      </div>
    );
  }

  return (
    <div>
      <div className="toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{archived ? 'Archived cabin attendant line checks' : 'Cabin Attendant Line Check (SA 540) — 12-month cycle, initial and recurrent'}</div>
        {!archived && !crewArchived && isAdmin && <button onClick={() => setCreating((v) => !v)}>{creating ? 'Cancel' : 'Add cabin attendant check'}</button>}
      </div>

      {!archived && creating && (
        <form className="card" onSubmit={createCheck}>
          {!crewMemberId && (
            <CrewMemberPicker
              members={crewOptions}
              value={newForm.linkedCrewMemberId}
              onSelect={(m) => {
                // Carries over an examiner/instructor/check pilot already
                // assigned to this candidate's upcoming Line Check from the
                // Planning page, instead of re-picking it here.
                const planned = m?.currency?.lineCheckDash8?.plannedAssignedTo || m?.currency?.lineCheckFokker100?.plannedAssignedTo;
                setNewForm((f) => ({
                  ...f,
                  linkedCrewMemberId: m?.id || '',
                  name: m?.name || f.name,
                  ...(planned && !f.assignedTo ? { assignedTo: planned.id, assessorId: planned.id, assessor: planned.name, assessorArn: planned.arn } : {}),
                }));
              }}
            />
          )}
          <div className="grid2">
            {crewMemberId
              ? <div className="field"><label>Candidate</label><input value={newForm.name} disabled /></div>
              : <div className="field"><label>Candidate name</label><input value={newForm.name} onChange={(e) => setNewForm({ ...newForm, name: e.target.value })} required /></div>}
            <div className="field"><label>Date</label><DateInput value={newForm.date} onChange={(e) => setNewForm({ ...newForm, date: e.target.value })} /></div>
          </div>
          <AssignedToPicker
            value={newForm.assignedTo}
            accessType="LINE_CHECK"
            fleet={toCaFleet(fleet)}
            onAssign={(s) => setNewForm((f) => ({ ...f, assignedTo: s?.id || '', assessorId: s?.id || f.assessorId, assessor: s?.name || f.assessor, assessorArn: s?.arn || f.assessorArn }))}
          />
          <div className="grid2">
            <AssessorPicker value={newForm.assessorId} accessType="LINE_CHECK" fleet={toCaFleet(fleet)} onSelect={(s) => setAssessor(s, (patch) => setNewForm((f) => ({ ...f, ...patch })))} />
            <div className="field">
              <label>Aircraft type</label>
              <select value={newForm.actype} onChange={(e) => setNewForm({ ...newForm, actype: e.target.value })}>
                <option value="">—</option>
                {AIRCRAFT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
          </div>
          <button type="submit" className="primary">Create check record</button>
        </form>
      )}
      {error && <div className="error-text">{error}</div>}

      {checks.length === 0 && <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No {archived ? 'archived ' : ''}cabin attendant checks yet.</div>}
      {sortNotCompletedFirst(checks).map((c) => (
        <div key={c.id} className="card row" onClick={() => setSelectedId(c.id)}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 500 }}>{c.details?.name}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{c.details?.actype || 'No aircraft type'} · {c.details?.date ? formatDate(c.details.date) : 'No date'}</div>
          </div>
          {c.result && <span className={`badge ${c.result === 'PASS' ? 'pass' : 'fail'}`}>{c.result}</span>}
        </div>
      ))}
    </div>
  );
}
