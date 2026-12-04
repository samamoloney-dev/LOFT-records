import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import { formatDate, formatUserRole } from '../lib/format';
import { FlightSyllabusList } from './SyllabusPanel';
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
  const [syllabusItems, setSyllabusItems] = useState([]);
  const [categoryNotes, setCategoryNotes] = useState([]);

  // Every trainee's syllabus items are re-signed on every flight (not
  // carried over), so this is scoped to this specific flight's own sign-off
  // state - pilots (phase-scoped) and cabin crew (no phases) alike, see
  // backend/src/routes/syllabus.js GET /flight/:flightId.
  function loadSyllabusItems() {
    api.get(`/api/syllabus/flight/${flight.id}`).then(setSyllabusItems).catch(() => {});
  }
  useEffect(loadSyllabusItems, [flight.id]);

  // Trainer comments on the LOFT Package (see SyllabusPanel.jsx's
  // CategoryNoteField) are entered per subject, not per flight - but they
  // were only ever visible by opening this flight and switching to its
  // Syllabus sub-tab. Surfaced here in the summary instead (scoped to just
  // the subjects actually covered on this flight, via syllabusItems above)
  // so a comment made on the LOFT package doesn't need digging for.
  function loadCategoryNotes() {
    if (trainee?.id) {
      api.get(`/api/syllabus/trainee/${trainee.id}/category-notes`).then(setCategoryNotes).catch(() => {});
    }
  }
  useEffect(loadCategoryNotes, [trainee?.id]);

  // Passed into FlightSyllabusList as its onChange - a sign-off or a
  // category note edit from within the expanded Syllabus sub-tab should
  // both refresh what's shown in this card's own summary above.
  function refreshSyllabus() {
    loadSyllabusItems();
    loadCategoryNotes();
  }

  const outstanding = syllabusItems.filter((i) => !i.completedAt);
  const flightCategories = [...new Set(syllabusItems.map((i) => i.category))];
  const flightCategoryNotes = categoryNotes.filter(
    (n) => n.section === 'SYLLABUS' && flightCategories.includes(n.category) && n.notes?.trim(),
  );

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
  const isFlightBlank = isBlank(flight.sectorDetails)
    && isBlank(flight.loftPerformanceRating)
    && isBlank(flight.debriefComments)
    && isBlank(flight.nextSortieNotes)
    && isBlank(flight.otherCompletedTasks)
    && isBlank(flight.assessorSignature)
    && isBlank(flight.candidateSignature)
    && !flight.acknowledgedByTrainee
    && outstanding.length === syllabusItems.length;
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
          ? { ...flight.sectorDetails, position, aircraft, destination, ...patch }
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
            {!isCabinAttendant && loftNumber ? `LOFT ${loftNumber} · ` : ''}
            {formatDate(flight.date)}{!isCabinAttendant && ` · ${Number(flight.hours)}h`}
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
      {/* Not every required task gets covered on every single flight -
          that's normal, not a failure. This is just a record of what this
          particular flight didn't get to; the running reminder of what's
          still genuinely outstanding lives on the trainee's LOFT package
          (SyllabusPanel/trainee-level Syllabus tab), where it's actually
          meant to stand out. Cabin crew only, per the operator's explicit
          request - pilots no longer get a per-flight Syllabus sub-tab
          either (see the subTab list below), so this summary would have
          nothing to link back to for them. */}
      {isCabinAttendant && outstanding.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
          <strong>Not covered on this flight ({outstanding.length}):</strong>{' '}
          {outstanding.slice(0, 8).map((i) => i.description).join(', ')}
          {outstanding.length > 8 ? ` and ${outstanding.length - 8} more` : ''} - still needed on a future flight.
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
                { key: 'syllabus', label: 'Syllabus' },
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
                    <label>Position</label>
                    <input
                      disabled={!canEdit}
                      value={position}
                      onChange={(e) => setPosition(e.target.value)}
                      onBlur={() => saveSectorDetails({ position })}
                      placeholder="e.g. CA1"
                    />
                  </div>
                  <div className="field">
                    <label>Aircraft</label>
                    {trainee?.fleet === 'CA_DASH_8' ? (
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
                  <div className="field">
                    <label>Destination</label>
                    <input
                      disabled={!canEdit}
                      value={destination}
                      onChange={(e) => setDestination(e.target.value)}
                      onBlur={() => saveSectorDetails({ destination })}
                    />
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

          {subTab === 'syllabus' && isCabinAttendant && (
            <FlightSyllabusList flightId={flight.id} trainee={trainee} onChange={refreshSyllabus} />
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
