import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import { formatDate, formatUserRole } from '../lib/format';
import { CaDutySheet } from '../components/CaDutySheet';
import { TrainerPicker } from '../components/TrainerPicker';
import { caSheetFor } from '../lib/caSheets';
import { AutoTextarea } from '../components/AutoTextarea';
import { PinSignature } from '../components/PinSignature';

const RATINGS = ['Below standard', 'Standard', 'Above average', 'Outstanding'];

// Matches the approach tally table in the Dash 8 / Metro 23 / Fokker 100
// Line Training Records - no circling approaches are conducted.
export const APPROACH_TYPES = ['ILS', 'LLZ', 'RNP LNAV', 'NDB', 'VOR', 'DGA'];

// The Dash 8 fleet covers two distinct aircraft variants - a cabin
// attendant's LOFT flights need to record which one, so a tally of each
// can be kept (see aircraftVariantTally in TraineeDetail.jsx). Only
// meaningful for CA_DASH_8 - the Fokker 100 fleet has no such split, so
// that field stays free text.
export const DASH_8_VARIANTS = ['Dash 8-100', 'Dash 8-300'];

// Recursively "nothing typed in" - mirrors backend/src/routes/flights.js's
// own isBlank, covers sectorDetails' nested route/approaches or
// position/aircraft/destination shape as well as plain string fields.
function isBlank(value) {
  if (value === null || value === undefined || value === '') return true;
  if (Array.isArray(value)) return value.every(isBlank);
  if (typeof value === 'object') return Object.values(value).every(isBlank);
  return false;
}

// Only HOTC/HOFO/Flight Ops Admin, and only shown while the flight
// genuinely has nothing recorded against it - per the operator's explicit
// request, this is for a flight added by mistake (wrong trainee,
// double-clicked "+ Add flight", etc.), not a way to erase a real training
// record. Deliberately narrower than the general admin role list used
// elsewhere in this file (excludes Alternate), matching the operator's
// exact wording.
const DELETE_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN'];

export function FlightRow({ flight, trainee, loftNumber, onChange, onDelete }) {
  const { user } = useAuth();
  const isCabinAttendant = trainee?.type === 'CABIN_ATTENDANT';
  const [editing, setEditing] = useState(false);
  const [subTab, setSubTab] = useState('details');
  const [comments, setComments] = useState(flight.debriefComments || '');
  const [rating, setRating] = useState(flight.loftPerformanceRating || '');
  const [route, setRoute] = useState(flight.sectorDetails?.route || '');
  const [approaches, setApproaches] = useState(
    flight.sectorDetails?.approaches?.length ? flight.sectorDetails.approaches : [{ type: '' }, { type: '' }],
  );
  const [position, setPosition] = useState(flight.sectorDetails?.position || '');
  const [aircraft, setAircraft] = useState(flight.sectorDetails?.aircraft || '');
  const [destination, setDestination] = useState(flight.sectorDetails?.destination || '');
  // Only used by a flight whose training captain's account no longer exists.
  const [assessorSig, setAssessorSig] = useState(flight.assessorSignature || '');
  const [nextSortie, setNextSortie] = useState(flight.nextSortieNotes || '');
  const [otherTasks, setOtherTasks] = useState(flight.otherCompletedTasks || '');
  const [error, setError] = useState(null);
  // Pilot flights only: the LOFT Package items signed against this flight, and
  // the trainer's comments on the subjects they belong to.
  const [syllabusItems, setSyllabusItems] = useState([]);
  const [categoryNotes, setCategoryNotes] = useState([]);
  useEffect(() => {
    if (!isCabinAttendant) api.get(`/api/syllabus/flight/${flight.id}`).then(setSyllabusItems).catch(() => {});
  }, [flight.id, isCabinAttendant]);
  useEffect(() => {
    if (!isCabinAttendant && trainee?.id) api.get(`/api/syllabus/trainee/${trainee.id}/category-notes`).then(setCategoryNotes).catch(() => {});
  }, [trainee?.id, isCabinAttendant]);
  const flightCategories = [...new Set(syllabusItems.map((i) => i.category))];
  const flightCategoryNotes = categoryNotes.filter(
    (n) => n.section === 'SYLLABUS' && flightCategories.includes(n.category) && n.notes?.trim(),
  );
  const [rego, setRego] = useState(flight.sectorDetails?.rego || '');
  const fleet = trainee?.fleet;
  const caSheet = flight.caSheet || {};
  const layout = isCabinAttendant ? caSheetFor(fleet, { loftNo: caSheet.loftNo || loftNumber, aircraft: flight.sectorDetails?.aircraft }) : null;
  const notTicked = layout ? layout.rows.filter((r) => !caSheet.ticks?.[r.key]) : [];

  // Only whoever created the flight may edit it - an ownership lock, not a
  // role check. Admins keep an override (mirrors backend canEditFlight) so
  // a flight opened by someone no longer around to finish it (or by an
  // admin during setup) doesn't sit open forever, permanently blocking that
  // trainee's next flight for everyone else.
  const isAdmin = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE'].includes(user.role);
  const canEdit = (user.id === flight.trainingCaptainId || isAdmin) && !flight.locked;
  const canAcknowledge = user.role === 'TRAINEE' && user.traineeId === flight.traineeId && flight.locked && !flight.acknowledgedByTrainee;
  // Once completed, only the training captain who completed it (or an
  // admin) can reopen it - cabin attendant flights only (see backend
  // flights.js /:id/reopen).
  const canReopen = isCabinAttendant && flight.locked && (user.id === flight.trainingCaptainId || isAdmin);
  // Hours is a required field on the "+ Add flight" form for pilots, so a
  // flight entered by mistake almost always still has one typed in - it's
  // deliberately not part of this check, otherwise virtually no pilot
  // flight would ever qualify as blank.
  const isFlightBlank = isBlank(fleet === 'CA_DASH_8' ? { ...flight.sectorDetails, aircraft: '' } : flight.sectorDetails)
    && isBlank(flight.caSheet?.ticks) && isBlank(flight.caSheet?.comments) && isBlank(flight.caSheet?.required)
    && isBlank(flight.loftPerformanceRating)
    && isBlank(flight.debriefComments)
    && isBlank(flight.nextSortieNotes)
    && isBlank(flight.otherCompletedTasks)
    && isBlank(flight.assessorSignature)
    && isBlank(flight.candidateSignature)
    && !flight.acknowledgedByTrainee
    && syllabusItems.every((i) => !i.completedAt);
  const canDelete = DELETE_ROLES.includes(user.role) && isFlightBlank;

  async function deleteFlight() {
    setError(null);
    if (!window.confirm('Delete this flight? It has no information recorded - this cannot be undone.')) return;
    try {
      await api.delete(`/api/flights/${flight.id}`);
      onDelete();
    } catch (err) { setError(err.message); }
  }

  async function saveComments() {
    setError(null);
    try {
      const updated = await api.patch(`/api/flights/${flight.id}`, { debriefComments: comments });
      onChange(updated);
    } catch (err) { setError(err.message); }
  }

  async function saveNextSortie() {
    setError(null);
    try {
      const updated = await api.patch(`/api/flights/${flight.id}`, { nextSortieNotes: nextSortie });
      onChange(updated);
    } catch (err) { setError(err.message); }
  }

  async function saveOtherTasks() {
    setError(null);
    try {
      const updated = await api.patch(`/api/flights/${flight.id}`, { otherCompletedTasks: otherTasks });
      onChange(updated);
    } catch (err) { setError(err.message); }
  }

  async function saveRating(value) {
    setError(null);
    setRating(value);
    try {
      const updated = await api.patch(`/api/flights/${flight.id}`, { loftPerformanceRating: value });
      onChange(updated);
    } catch (err) { setError(err.message); }
  }

  async function saveSectorDetails(patch) {
    setError(null);
    try {
      const updated = await api.patch(`/api/flights/${flight.id}`, {
        sectorDetails: isCabinAttendant
          ? { ...flight.sectorDetails, position, aircraft, destination, rego, ...patch }
          : { ...flight.sectorDetails, route, approaches, ...patch },
      });
      onChange(updated);
    } catch (err) { setError(err.message); }
  }

  function updateApproachType(index, value) {
    const next = approaches.map((a, i) => (i === index ? { type: value } : a));
    setApproaches(next);
    saveSectorDetails({ approaches: next });
  }

  // LOFT number, AM/PM and the in-flight trainer live with the duty sheet.
  async function saveSheetHeader(patch) {
    setError(null);
    try { onChange(await api.put(`/api/ca-training/flight/${flight.id}`, patch)); }
    catch (err) { setError(err.message); }
  }

  async function saveSignature(patch) {
    setError(null);
    try {
      const updated = await api.patch(`/api/flights/${flight.id}`, patch);
      onChange(updated);
    } catch (err) { setError(err.message); }
  }

  async function finalize() {
    setError(null);
    try { onChange(await api.post(`/api/flights/${flight.id}/finalize`)); }
    catch (err) { setError(err.message); }
  }

  async function reopen() {
    setError(null);
    try { onChange(await api.post(`/api/flights/${flight.id}/reopen`)); }
    catch (err) { setError(err.message); }
  }

  async function acknowledge() {
    setError(null);
    try { onChange(await api.post(`/api/flights/${flight.id}/acknowledge`)); }
    catch (err) { setError(err.message); }
  }

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div style={{ fontWeight: 500 }}>
            {(isCabinAttendant ? caSheet.loftNo || loftNumber : loftNumber) ? `LOFT ${isCabinAttendant ? caSheet.loftNo || loftNumber : loftNumber} · ` : ''}
            {formatDate(flight.date)}{!isCabinAttendant && ` · ${Number(flight.hours)}h`}
            {isCabinAttendant && caSheet.period ? ` (${caSheet.period})` : ''}
            {isCabinAttendant && fleet === 'CA_DASH_8' ? ` · ${layout.title}` : ''}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {flight.locked ? (isCabinAttendant ? 'Completed' : 'Finalised') : 'Draft'}
            {flight.locked && flight.trainingCaptainName ? ` · ${flight.trainingCaptainRole ? formatUserRole(flight.trainingCaptainRole) : 'Trainer'}: ${flight.trainingCaptainName}` : ''}
            {flight.acknowledgedByTrainee ? ' · Acknowledged by trainee' : ''}
            {flight.archived ? ' · Archived' : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {canReopen && <button onClick={reopen}>Reopen</button>}
          <button onClick={() => setEditing((v) => !v)}>{editing ? 'Close' : 'Open'}</button>
          {canDelete && <button className="danger" onClick={deleteFlight}>Delete</button>}
        </div>
      </div>
      {error && !editing && <div className="error-text">{error}</div>}

      {isCabinAttendant ? (
        <>
          {flight.otherCompletedTasks && (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 8 }}>
              <strong>Other Completed Tasks:</strong> {flight.otherCompletedTasks}
            </div>
          )}
          {flight.debriefComments && (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
              <strong>Development Required:</strong> {flight.debriefComments}
            </div>
          )}
          {flight.nextSortieNotes && (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
              <strong>Homework:</strong> {flight.nextSortieNotes}
            </div>
          )}
        </>
      ) : (
        <>
          {flight.debriefComments && (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 8 }}>
              <strong>Flight Comments:</strong> {flight.debriefComments}
            </div>
          )}
          {flight.nextSortieNotes && (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
              <strong>Next Flight:</strong> {flight.nextSortieNotes}
            </div>
          )}
        </>
      )}
      {/* Not every heading gets covered on every flight - that's normal. What
          still hasn't been ticked on any flight is listed above the flights. */}
      {isCabinAttendant && notTicked.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
          <strong>Not ticked on this flight:</strong> {notTicked.map((r) => r.label).join(', ')}
        </div>
      )}
      {flightCategoryNotes.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
          <strong>LOFT Package comments:</strong>
          {flightCategoryNotes.map((n) => (
            <div key={n.category} style={{ marginTop: 2 }}>{n.category}: {n.notes}</div>
          ))}
        </div>
      )}

      {editing && (
        <div style={{ marginTop: '0.75rem' }}>
          {/* Pilot flights are a single page, so only cabin crew need tabs. */}
          {isCabinAttendant && (
            <div style={{ display: 'flex', gap: 0, marginBottom: '0.875rem', borderBottom: '0.5px solid var(--border)', flexWrap: 'wrap' }}>
              {[
                { key: 'details', label: 'Flight Details' },
                { key: 'tasks', label: fleet === 'CA_DASH_8' ? 'Required Tasks' : 'Duties' },
                { key: 'other', label: 'Other Completed Tasks' },
                { key: 'development', label: 'Development Required' },
                { key: 'homework', label: 'Homework' },
              ].map((t) => (
                <button
                  key={t.key}
                  onClick={() => setSubTab(t.key)}
                  style={{ border: 'none', background: 'none', padding: '6px 12px', borderBottom: subTab === t.key ? '2px solid var(--text-primary)' : '2px solid transparent', fontWeight: subTab === t.key ? 500 : 400 }}
                >{t.label}</button>
              ))}
            </div>
          )}

          {subTab === 'details' && (
            <>
              {isCabinAttendant ? (
                <div className="grid2" style={{ marginBottom: '0.875rem' }}>
                  <div className="field">
                    <label>LOFT #</label>
                    <input
                      type="number" min="1" disabled={!canEdit}
                      key={caSheet.loftNo || loftNumber}
                      defaultValue={caSheet.loftNo || loftNumber || ''}
                      onBlur={(e) => Number(e.target.value) > 0 && Number(e.target.value) !== caSheet.loftNo && saveSheetHeader({ loftNo: Number(e.target.value) })}
                    />
                  </div>
                  {layout.hasPeriod && (
                    <div className="field">
                      <label>AM / PM</label>
                      <select disabled={!canEdit} value={caSheet.period || ''} onChange={(e) => saveSheetHeader({ period: e.target.value || null })}>
                        <option value="">—</option>
                        <option value="AM">AM</option>
                        <option value="PM">PM</option>
                      </select>
                    </div>
                  )}
                  {layout.hasPosition && (
                    <div className="field">
                      <label>Position</label>
                      <input
                        disabled={!canEdit}
                        value={position}
                        onChange={(e) => setPosition(e.target.value)}
                        onBlur={() => saveSectorDetails({ position })}
                        placeholder="e.g. CA1"
                      />
                    </div>
                  )}
                  <div className="field">
                    <label>{fleet === 'CA_DASH_8' ? 'Dash 8 type' : 'Aircraft'}</label>
                    {fleet === 'CA_DASH_8' ? (
                      <select
                        disabled={!canEdit}
                        value={aircraft}
                        onChange={(e) => { setAircraft(e.target.value); saveSectorDetails({ aircraft: e.target.value }); }}
                      >
                        <option value="">—</option>
                        {DASH_8_VARIANTS.map((v) => <option key={v} value={v}>{v}</option>)}
                      </select>
                    ) : (
                      <input
                        disabled={!canEdit}
                        value={aircraft}
                        onChange={(e) => setAircraft(e.target.value)}
                        onBlur={() => saveSectorDetails({ aircraft })}
                      />
                    )}
                  </div>
                  {fleet === 'CA_DASH_8' && (
                    <div className="field">
                      <label>Aircraft</label>
                      <input
                        disabled={!canEdit}
                        value={rego}
                        onChange={(e) => setRego(e.target.value)}
                        onBlur={() => saveSectorDetails({ rego })}
                        placeholder="Registration"
                      />
                    </div>
                  )}
                  <div className="field">
                    <label>Destination</label>
                    <input
                      disabled={!canEdit}
                      value={destination}
                      onChange={(e) => setDestination(e.target.value)}
                      onBlur={() => saveSectorDetails({ destination })}
                    />
                  </div>
                  <div className="field">
                    <label>In-Flight Trainer</label>
                    {isAdmin && canEdit && !flight.assessorSignature ? (
                      <TrainerPicker value={flight.trainingCaptainId} fleet={fleet} onSelect={(id) => id && saveSheetHeader({ trainerId: id })} />
                    ) : (
                      <div style={{ fontSize: 14, padding: '6px 0' }}>{flight.trainingCaptainName || '—'}</div>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="field">
                    <label>Route</label>
                    <input
                      disabled={!canEdit}
                      value={route}
                      onChange={(e) => setRoute(e.target.value)}
                      onBlur={() => saveSectorDetails({ route })}
                    />
                  </div>

                  <div className="field"><label>Approaches flown</label></div>
                  <div className="grid2" style={{ marginBottom: '0.875rem' }}>
                    {approaches.map((a, i) => (
                      <select key={i} disabled={!canEdit} value={a.type || ''} onChange={(e) => updateApproachType(i, e.target.value)}>
                        <option value="">Approach {i + 1} — none</option>
                        {APPROACH_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                      </select>
                    ))}
                  </div>
                </>
              )}

              {!isCabinAttendant && (
                <>
                  <div className="field">
                    <label>Flight Comments</label>
                    <AutoTextarea
                      disabled={!canEdit}
                      value={comments}
                      onChange={(e) => setComments(e.target.value)}
                      onBlur={saveComments}
                      minHeight={70}
                    />
                  </div>
                  <div className="field">
                    <label>Next Flight</label>
                    <AutoTextarea
                      disabled={!canEdit}
                      value={nextSortie}
                      onChange={(e) => setNextSortie(e.target.value)}
                      onBlur={saveNextSortie}
                      minHeight={70}
                      placeholder="What should the next Training Captain focus on?"
                    />
                  </div>
                  <div className="field">
                    <label>LOFT performance rating</label>
                    <select disabled={!canEdit} value={rating} onChange={(e) => saveRating(e.target.value)}>
                      <option value="">—</option>
                      {RATINGS.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                  </div>
                </>
              )}

              <div style={{ fontSize: 12, fontStyle: 'italic', color: 'var(--text-secondary)', margin: '0.75rem 0' }}>
                We, the undersigned, do hereby mutually agree upon and accept the comment written in
                this document as being a correct and honest account of the performance of the
                Applicant in each and every procedure carried out.
              </div>
              <div className="grid2">
                {flight.trainingCaptainId ? (
                  <PinSignature
                    label="Assessor signature" personType="user" personId={flight.trainingCaptainId}
                    signedName={flight.assessorSignature} signedAt={flight.assessorSignatureAt} disabled={!canEdit}
                    onSigned={(name, at) => saveSignature({ assessorSignature: name, assessorSignatureAt: at })}
                  />
                ) : (
                  <div className="field">
                    <label>Assessor signature</label>
                    <input
                      disabled={!canEdit}
                      value={assessorSig}
                      onChange={(e) => setAssessorSig(e.target.value)}
                      onBlur={() => saveSignature({ assessorSignature: assessorSig })}
                    />
                  </div>
                )}
                <PinSignature
                  label="Candidate signature" personType="trainee" personId={flight.traineeId}
                  signedName={flight.candidateSignature} signedAt={flight.candidateSignatureAt} disabled={!canEdit}
                  onSigned={(name, at) => saveSignature({ candidateSignature: name, candidateSignatureAt: at })}
                />
              </div>

              {canEdit && <button className="primary" onClick={finalize}>{isCabinAttendant ? 'Completed' : 'Finalise flight'}</button>}
              {canAcknowledge && <button className="primary" onClick={acknowledge}>Acknowledge debrief</button>}
            </>
          )}

          {subTab === 'tasks' && isCabinAttendant && (
            <CaDutySheet flight={flight} fleet={fleet} canEdit={canEdit} onChange={onChange} />
          )}

          {subTab === 'other' && isCabinAttendant && (
            <div className="field">
              <label>Other Completed Tasks</label>
              <AutoTextarea
                disabled={!canEdit}
                value={otherTasks}
                onChange={(e) => setOtherTasks(e.target.value)}
                onBlur={saveOtherTasks}
                minHeight={100}
                placeholder="Anything else the trainee completed on this flight"
              />
            </div>
          )}

          {subTab === 'development' && isCabinAttendant && (
            <div className="field">
              <label>Development Required</label>
              <AutoTextarea
                disabled={!canEdit}
                value={comments}
                onChange={(e) => setComments(e.target.value)}
                onBlur={saveComments}
                minHeight={100}
                placeholder="Areas the trainee needs to work on"
              />
            </div>
          )}

          {subTab === 'homework' && isCabinAttendant && (
            <div className="field">
              <label>Homework</label>
              <AutoTextarea
                disabled={!canEdit}
                value={nextSortie}
                onChange={(e) => setNextSortie(e.target.value)}
                onBlur={saveNextSortie}
                minHeight={100}
                placeholder="What should the trainee prepare/study before the next flight?"
              />
            </div>
          )}

          {error && <div className="error-text">{error}</div>}
        </div>
      )}
    </div>
  );
}
