import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { AssessorPicker } from '../components/AssessorPicker';
import { AssignedToPicker } from '../components/AssignedToPicker';
import { CrewMemberPicker } from '../components/CrewMemberPicker';
import { PinSignature } from '../components/PinSignature';
import { ArchiveButton } from '../components/ArchiveButton';
import { DeleteButton } from '../components/DeleteButton';
import { PrintButton } from '../components/PrintButton';
import { ReferenceDocIcon } from '../components/ReferenceDocIcon';
import { openPrintWindow } from '../lib/print';
import { buildPilotLineCheckHtml } from '../lib/printBuilders';
import { formatDate, formatUserRole } from '../lib/format';
import { competencyStatus } from '../lib/dueStatus';
import { visibleCheckFormItems } from '../lib/checkFormItems';
import { sortNotCompletedFirst } from '../lib/sortChecks';
import { ReferenceDocLine } from '../components/ReferenceDocLine';
import { useOptimisticSave } from '../lib/optimisticSave';
import { DateInput } from '../components/DateInput';
import { CheckDateAmend } from '../components/CheckDateAmend';

// Recurring pilot Line Check (SA_490 - 365 days from the initial Check to
// Line date, then every 365 days after - see backend/src/lib/currency.js).
// One generic item catalogue for every pilot fleet (see check-form-items.js
// FORM_KEYS/PILOT_LINE_CHECK, editable from Syllabus > Check Forms), keyed
// by item.id rather than a fixed source-code list. crewMemberId/
// crewMemberName/fleet scope this to one Crew roster member's own recurring
// Line Checks (see CrewDetail.jsx) - when omitted (Checks tab's own Pilots >
// Line Check), a CrewMemberPicker lets the assessor pick any pilot instead,
// mirroring CaChecks.jsx's identical ad-hoc mode.
const REFRESHER_ITEM_NAME = 'Refresher training and check';
const AIRCRAFT_TYPES = ['Fokker 100', 'Dash 8', 'Metro'];
// Only HOTC, HOFO, Flight Ops Admin and Alternate can add a new check
// record - mirrors backend/src/routes/checks.js POST /.
const ADMIN_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE'];
// SA_490 only lists LHS/RHS (unlike ProficiencyChecks' three-seat check).
const SEAT_OPTIONS = ['LHS', 'RHS'];

const emptyDetails = () => ({
  date: '', assessorId: '', assessor: '', assessorArn: '', actype: '', comments: '',
  assessorSig: '', candidateSig: '', results: {}, seatCheck: [],
});
const emptyNewForm = () => ({ ...emptyDetails(), assignedTo: '' });

// The Terminal section lists every named approach type (ILS/RNAV/VOR/NDB/
// LLZ/DME or GNSS Arrival - see migration 0067) so the assessor can pick
// whichever one was actually flown - only one approach is flown per check,
// so unlike every other section here, this one is satisfied by a single
// item ticked ✓ rather than requiring every item individually answered.
const TERMINAL_SECTION = 'Terminal';

// Turbulence penetration is either demonstrated or described on a given
// check, never both - same "only one of this pair required" shape as the
// Terminal section above, just keyed by item description rather than by
// whole section since these two items sit alongside other, individually-
// mandatory items within In-flight Procedures and Tolerances.
const TURBULENCE_ITEM_NAMES = ['Turbulence penetration - Demonstrated', 'Turbulence penetration - Described'];

function groupBySection(items) {
  const map = new Map();
  for (const item of items) {
    const key = item.section || '—';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return [...map.entries()];
}

// "Refresher training and check" isn't ticked by hand on this form - it
// reflects whether the crew member's own Refresher Training competency
// (see crew.js /:id/competencies) is currently held, so it can never fall
// out of sync with the date actually on file for them.
function RefresherTrainingRow({ refresherCompetency }) {
  const isCurrent = !!refresherCompetency
    && !refresherCompetency.na
    && !!refresherCompetency.dueDate
    && competencyStatus(refresherCompetency.dueDate) !== 'overdue';

  return (
    <div className="row" style={{ cursor: 'default' }}>
      <div style={{ flex: 1 }}>
        <div style={{ fontSize: 13 }}>{REFRESHER_ITEM_NAME}</div>
        <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
          {refresherCompetency?.dueDate
            ? `Refresher Training competency due ${formatDate(refresherCompetency.dueDate)}`
            : 'No Refresher Training date on file for this crew member'}
        </div>
      </div>
      <span className={`badge ${isCurrent ? 'pass' : 'fail'}`}>{isCurrent ? '✓ Current' : 'Not current'}</span>
    </div>
  );
}

function isItemAnswered(item, value) {
  return value !== undefined;
}

function ItemRow({ item, value, disabled, onChange }) {
  if (item.kind === 'text') {
    return (
      <div className="field" style={{ margin: '0 0 10px' }}>
        <label>
          {item.description}
          <ReferenceDocIcon document={item.referenceDocument} name={item.referenceDocumentName} />
        </label>
        <input defaultValue={value || ''} disabled={disabled} onBlur={(e) => onChange(e.target.value)} />
      </div>
    );
  }

  if (item.kind === 'score') {
    return (
      <div className="row" style={{ cursor: 'default' }}>
        <div style={{ flex: 1, fontSize: 13 }}>
          {item.description}
          <ReferenceDocIcon document={item.referenceDocument} name={item.referenceDocumentName} />
        </div>
        <input
          type="number" min="1" max="5" style={{ width: 60 }}
          disabled={disabled} defaultValue={value ?? ''}
          onBlur={(e) => onChange(e.target.value ? Number(e.target.value) : undefined)}
        />
      </div>
    );
  }

  // Plain tick, with N/A where the item may not apply (kind 'tick_na').
  return (
    <div className="row" style={{ cursor: 'default' }}>
      <div style={{ flex: 1, fontSize: 13 }}>
        {item.description}
        <ReferenceDocIcon document={item.referenceDocument} name={item.referenceDocumentName} />
      </div>
      <div style={{ display: 'flex', gap: 4 }}>
        <button type="button" className={`tick-btn ${value === true ? 'active-pass' : ''}`} disabled={disabled} onClick={() => onChange(true)}>✓</button>
        <button type="button" className={`tick-btn ${value === false ? 'active-fail' : ''}`} disabled={disabled} onClick={() => onChange(false)}>✗</button>
        {item.kind === 'tick_na' && (!disabled || value === 'NA') && (
          <button type="button" className={`tick-btn ${value === 'NA' ? 'active-pass' : ''}`} disabled={disabled} onClick={() => onChange('NA')}>N/A</button>
        )}
      </div>
    </div>
  );
}

export function PilotLineCheck({ crewMemberId, crewMemberName, archived = false, fleet, crewArchived = false }) {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user.role);
  const [checks, setChecks] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [newForm, setNewForm] = useState(emptyNewForm());
  const [error, setError] = useState(null);
  const [items, setItems] = useState([]);
  const [refresherCompetency, setRefresherCompetency] = useState(null);
  const [crewOptions, setCrewOptions] = useState([]);

  const selected = checks.find((c) => c.id === selectedId);
  // Falls back to the check's own crew link/snapshot name in ad-hoc mode
  // (no crewMemberId prop), where there's no single fixed pilot to scope to.
  const activeCrewMemberId = crewMemberId || selected?.crewMemberId;
  const activeCrewMemberName = crewMemberName || selected?.crewMemberName || 'Unknown pilot';

  useEffect(() => {
    // fleet can be undefined for a pilot ticked on more than one fleet
    // (see CrewDetail.jsx) - falls back to the unfiltered list, which just
    // means they'd also see the Dash 8/Metro 23-only "Narrow runway
    // supplement" item even if only one of their fleets needs it.
    const fleetParam = fleet ? `&fleet=${fleet}` : '';
    api.get(`/api/check-form-items?formKey=PILOT_LINE_CHECK${fleetParam}&includeArchived=true`).then(setItems).catch(() => {});
  }, [fleet]);
  useEffect(() => {
    if (!activeCrewMemberId) return;
    api.get(`/api/crew/${activeCrewMemberId}/competencies`)
      .then((rows) => setRefresherCompetency(rows.find((r) => r.name === 'Refresher Training') || null))
      .catch(() => {});
  }, [activeCrewMemberId]);
  useEffect(() => {
    // Carries over an examiner/instructor/check pilot already assigned to
    // this crew member's upcoming Line Check from the Planning page - only
    // relevant when scoped to one crew member; the ad-hoc CrewMemberPicker
    // below carries this over itself once a pilot is picked instead.
    if (!crewMemberId) return;
    api.get(`/api/crew/${crewMemberId}`)
      .then((m) => setNewForm((f) => {
        const planned = m.currency?.lineCheck?.plannedAssignedTo;
        return planned && !f.assignedTo
          ? { ...f, assignedTo: planned.id, assessorId: planned.id, assessor: planned.name, assessorArn: planned.arn }
          : f;
      }))
      .catch(() => {});
  }, [crewMemberId]);
  useEffect(() => {
    if (crewMemberId) return;
    api.get('/api/crew?type=PILOT').then(setCrewOptions).catch(() => {});
  }, [crewMemberId]);

  function load() {
    api.get(`/api/checks?checkType=PILOT_LINE_CHECK&archived=${archived}${crewMemberId ? `&crewMemberId=${crewMemberId}` : ''}`)
      .then(setChecks)
      .catch((e) => setError(e.message));
  }
  useEffect(load, [archived, crewMemberId]);

  // Unfiltered by archived status - each render site below narrows this to
  // that specific check's own results via visibleCheckFormItems, so an
  // archived item is only ever shown if that particular check already
  // answered it (see lib/checkFormItems.js).
  const allTickableItems = items.filter((i) => i.description !== REFRESHER_ITEM_NAME);

  async function createCheck(e) {
    e.preventDefault();
    setError(null);
    const targetCrewMemberId = crewMemberId || newForm.linkedCrewMemberId;
    if (!targetCrewMemberId) return;
    try {
      const { assignedTo, linkedCrewMemberId, ...details } = newForm;
      await api.post('/api/checks', { checkType: 'PILOT_LINE_CHECK', appliesTo: 'PILOT', assignedTo: assignedTo || undefined, crewMemberId: targetCrewMemberId, details });
      setCreating(false);
      setNewForm(emptyNewForm());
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

  function setItemResult(check, itemId, value) {
    patchDetails(check, { results: { ...(check.details?.results || {}), [itemId]: value } });
  }

  function toggleSeat(check, currentSeats, seat) {
    const next = currentSeats.includes(seat) ? currentSeats.filter((s) => s !== seat) : [...currentSeats, seat];
    patchDetails(check, { seatCheck: next });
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

  async function setScore(check, score) {
    setError(null);
    try {
      const updated = await api.patch(`/api/checks/${check.id}`, { score });
      setChecks((cs) => cs.map((c) => (c.id === updated.id ? updated : c)));
    } catch (err) { setError(err.message); }
  }

  async function reassign(check, staffMember) {
    setError(null);
    try {
      const updated = await api.patch(`/api/checks/${check.id}`, {
        assignedTo: staffMember?.id || null,
        details: { ...check.details, assessorId: staffMember?.id || check.details?.assessorId, assessor: staffMember?.name || check.details?.assessor, assessorArn: staffMember?.arn || check.details?.assessorArn },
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
    const name = crewMemberName || check.crewMemberName || '';
    openPrintWindow(`Line Check - ${name}`, buildPilotLineCheckHtml(check, items, refresherCompetency, name));
  }

  if (selected) {
    const d = selected.details || {};
    const results = d.results || {};
    const seatCheck = Array.isArray(d.seatCheck) ? d.seatCheck : [];
    const locked = !!selected.completedAt;
    const tickableItems = visibleCheckFormItems(allTickableItems, results);
    const sections = groupBySection(tickableItems);
    const nonTerminalItems = tickableItems.filter((i) => i.section !== TERMINAL_SECTION && !TURBULENCE_ITEM_NAMES.includes(i.description));
    const terminalItems = tickableItems.filter((i) => i.section === TERMINAL_SECTION);
    const turbulenceItems = tickableItems.filter((i) => TURBULENCE_ITEM_NAMES.includes(i.description));
    const terminalAnswered = terminalItems.length === 0 || terminalItems.some((item) => results[item.id] === true);
    const turbulenceAnswered = turbulenceItems.length === 0 || turbulenceItems.some((item) => results[item.id] === true);
    const allItemsAnswered = tickableItems.length > 0
      && nonTerminalItems.every((item) => isItemAnswered(item, results[item.id]))
      && terminalAnswered
      && turbulenceAnswered;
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
          <div style={{ fontSize: 16, fontWeight: 500 }}>{activeCrewMemberName} — Line Check</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{d.actype || 'No aircraft type'} · {d.date ? formatDate(d.date) : 'No date'}</div>
        </div>

        <CheckDateAmend check={selected} setChecks={setChecks} />
        <ReferenceDocLine formKey="PILOT_LINE_CHECK" revision={selected.formRevision} />
        <div className="card">
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 6 }}>
            {selected.assignedToName ? `${selected.assignedToRole ? formatUserRole(selected.assignedToRole) : 'Assigned to'} ${selected.assignedToName}${selected.assignedToArn ? ` · ARN ${selected.assignedToArn}` : ''}` : 'Unassigned'}
          </div>
          <AssignedToPicker value={selected.assignedTo} accessType="LINE_CHECK" fleet={fleet} onAssign={(s) => reassign(selected, s)} />
        </div>

        <div className="card">
          <div className="grid2">
            <AssessorPicker value={d.assessorId} accessType="LINE_CHECK" fleet={fleet} disabled={locked} onSelect={(s) => setAssessor(s, (patch) => patchDetails(selected, patch))} />
            <div className="field"><label>Assessor ARN</label><input value={d.assessorArn || ''} disabled /></div>
          </div>
          <div className="field">
            <label>Aircraft type</label>
            <select value={d.actype || ''} disabled={locked} onChange={(e) => patchDetails(selected, { actype: e.target.value })}>
              <option value="">—</option>
              {AIRCRAFT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
        </div>

        <div className="card">
          <RefresherTrainingRow refresherCompetency={refresherCompetency} />
        </div>

        {sections.map(([sectionName, sectionItems]) => (
          <div key={sectionName} className="card">
            <div style={{ fontWeight: 500, marginBottom: 8 }}>{sectionName}</div>
            {sectionName === TERMINAL_SECTION && (
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
                Tick ✓ the one approach actually flown - the rest can be left blank.
              </div>
            )}
            {sectionItems.map((item, i) => (
              <div key={item.id}>
                {TURBULENCE_ITEM_NAMES.includes(item.description) && sectionItems.findIndex((it) => TURBULENCE_ITEM_NAMES.includes(it.description)) === i && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '4px 0 8px' }}>
                    Tick ✓ whichever was actually done - demonstrated or described - the other can be left blank.
                  </div>
                )}
                <ItemRow
                  item={item}
                  value={results[item.id]}
                  disabled={locked}
                  onChange={(v) => setItemResult(selected, item.id, v)}
                />
              </div>
            ))}
          </div>
        ))}

        <div className="card">
          <div style={{ fontWeight: 500, marginBottom: 6 }}>Check Conducted In</div>
          <div style={{ display: 'flex', gap: 8 }}>
            {SEAT_OPTIONS.map((seat) => (
              <button
                key={seat}
                type="button"
                disabled={locked}
                className={seatCheck.includes(seat) ? 'primary' : ''}
                onClick={() => toggleSeat(selected, seatCheck, seat)}
              >{seat}</button>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="field"><label>Comments</label><textarea defaultValue={d.comments} disabled={locked} onBlur={(e) => patchDetails(selected, { comments: e.target.value })} style={{ minHeight: 60 }} /></div>
          <div className="grid2">
            {selected.assignedTo ? (
              <PinSignature
                label="Assessor signature" personType="user" personId={selected.assignedTo}
                signedName={d.assessorSig} signedAt={d.assessorSigAt} disabled={locked}
                onSigned={(name, at) => patchDetails(selected, { assessorSig: name, assessorSigAt: at })}
              />
            ) : (
              <div className="field"><label>Assessor signature</label><input defaultValue={d.assessorSig} disabled={locked} onBlur={(e) => patchDetails(selected, { assessorSig: e.target.value })} /></div>
            )}
            <PinSignature
              label="Candidate signature" personType="crewMember" personId={activeCrewMemberId}
              signedName={d.candidateSig} signedAt={d.candidateSigAt} disabled={locked}
              onSigned={(name, at) => patchDetails(selected, { candidateSig: name, candidateSigAt: at })}
            />
          </div>
        </div>

        {!locked && (
          <div className="card" style={{ background: 'var(--bg-warning)', color: 'var(--text-warning)', fontSize: 12 }}>
            DO NOT SELECT UNTIL ALL THE FORM HAS BEEN COMPLETED. SELECTING THIS WILL LOCK THE FORM.
          </div>
        )}
        {!locked && !allItemsAnswered && (
          <div className="card" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Every item above must be ticked before the overall assessment can be set.
          </div>
        )}
        <div className="card">
          <div className="grid2">
            <div className="field">
              <label>Overall score (1–5)</label>
              <input type="number" min="1" max="5" disabled={locked} defaultValue={selected.score || ''} onBlur={(e) => setScore(selected, Number(e.target.value) || null)} />
            </div>
            <div className="field">
              <label>Overall assessment</label>
              <select disabled={locked || !allItemsAnswered} value={selected.result || ''} onChange={(e) => setResult(selected, e.target.value || null)}>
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
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{archived ? 'Archived Line Checks' : 'Line Check — due 365 days from the initial Check to Line date, then every 365 days after'}</div>
        {!archived && !crewArchived && isAdmin && <button onClick={() => setCreating((v) => !v)}>{creating ? 'Cancel' : 'Log Line Check'}</button>}
      </div>

      {!archived && creating && (
        <form className="card" onSubmit={createCheck}>
          {!crewMemberId && (
            <CrewMemberPicker
              members={crewOptions}
              value={newForm.linkedCrewMemberId}
              label="Pilot"
              allowUnlinked={false}
              onSelect={(m) => {
                // Carries over an examiner/instructor/check pilot already
                // assigned to this pilot's upcoming Line Check from the
                // Planning page, instead of re-picking it here.
                const planned = m?.currency?.lineCheck?.plannedAssignedTo;
                setNewForm((f) => ({
                  ...f,
                  linkedCrewMemberId: m?.id || '',
                  ...(planned && !f.assignedTo ? { assignedTo: planned.id, assessorId: planned.id, assessor: planned.name, assessorArn: planned.arn } : {}),
                }));
              }}
            />
          )}
          <div className="grid2">
            <div className="field"><label>Date</label><DateInput value={newForm.date} onChange={(e) => setNewForm({ ...newForm, date: e.target.value })} required /></div>
            <div className="field">
              <label>Aircraft type</label>
              <select value={newForm.actype} onChange={(e) => setNewForm({ ...newForm, actype: e.target.value })}>
                <option value="">—</option>
                {AIRCRAFT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
          </div>
          <AssignedToPicker
            value={newForm.assignedTo}
            accessType="LINE_CHECK"
            fleet={fleet}
            onAssign={(s) => setNewForm((f) => ({ ...f, assignedTo: s?.id || '', assessorId: s?.id || f.assessorId, assessor: s?.name || f.assessor, assessorArn: s?.arn || f.assessorArn }))}
          />
          <AssessorPicker value={newForm.assessorId} accessType="LINE_CHECK" fleet={fleet} onSelect={(s) => setAssessor(s, (patch) => setNewForm((f) => ({ ...f, ...patch })))} />
          <button type="submit" className="primary">Create check record</button>
        </form>
      )}
      {error && <div className="error-text">{error}</div>}

      {checks.length === 0 && <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No {archived ? 'archived ' : ''}Line Checks yet.</div>}
      {sortNotCompletedFirst(checks).map((c) => (
        <div key={c.id} className="card row" onClick={() => setSelectedId(c.id)}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 500 }}>{crewMemberId ? (c.details?.date ? formatDate(c.details.date) : 'No date') : (c.crewMemberName || 'Unknown pilot')}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {crewMemberId
                ? <>{c.details?.actype || 'No aircraft type'} · {c.details?.assessor ? `Assessor: ${c.details.assessor}` : 'No assessor'}</>
                : <>{c.details?.date ? formatDate(c.details.date) : 'No date'} · {c.details?.actype || 'No aircraft type'}</>}
            </div>
          </div>
          {c.result && <span className={`badge ${c.result === 'PASS' ? 'pass' : 'fail'}`}>{c.result}</span>}
        </div>
      ))}
    </div>
  );
}
