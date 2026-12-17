import { useEffect, useState, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { FlightRow, APPROACH_TYPES, DASH_8_VARIANTS } from './FlightRow';
import { CtlForm } from './CtlForm';
import { SyllabusItemsList, PhaseCompletionPanel } from './SyllabusPanel';
import { CaProgress, CaRequiredFlights, CaDiscussionList } from './CaRecord';
import { Phase4Form } from './Phase4Form';
import { GroundSchoolPanel } from './GroundSchoolPanel';
import { LandingAssessmentForm } from './LandingAssessmentForm';
import { CaptainInTrainingForm } from './CaptainInTrainingForm';
import { ClearanceTab } from './ClearanceTab';
import { ArchiveButton } from '../components/ArchiveButton';
import { TabBar } from '../components/TabBar';
import { formatFleet, formatTraineeRole } from '../lib/format';
import { DateInput } from '../components/DateInput';

const ADMIN_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE'];

// Anyone who trains or checks trainees (pilot or cabin crew side) can log a
// flight - Check Captain conducts LOFT too, per the operator's explicit
// correction, not just Training Captain. Mirrors
// backend/src/middleware/roles.js FLIGHT_CREATOR_ROLES.
const FLIGHT_CREATOR_ROLES = [
  'HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE', 'EXAMINER',
  'TRAINING_CAPTAIN', 'CC', 'CA_TRAINER', 'CA_CHECKER', 'CA_MANAGER',
];

// The Landing Assessment tab only applies to Fokker 100/Dash 8 pilot
// trainees (Metro 23 doesn't require it) - appended conditionally rather
// than being a fixed tab like the rest.
const LANDING_ASSESSMENT_FLEETS = ['FOKKER_100', 'DASH_8'];

// A trainee entered on the Captain track from the start of LOFT (see
// Trainees.jsx's Captain role option) gets Captain in Training assessments
// on their own LOFT tab, next to Landing Assessment - same form/checkType
// as the crew-level flow for an already-qualified First Officer upgrading
// later (see CrewDetail.jsx CurrencyFolder's citPrelim/citFinal), just
// scoped by traineeId instead of crewMemberId.
function pilotTabs(fleet, role) {
  const tabs = [
    { key: 'groundSchool', label: 'Ground School' },
    { key: 'flights', label: 'Flights' },
    { key: 'syllabus', label: 'Syllabus' },
    { key: 'discussion', label: 'Line Training Discussion' },
    { key: 'phase4', label: 'Phase 4' },
    { key: 'phase', label: 'Phase Completion' },
    { key: 'ctl', label: 'Check to Line' },
    { key: 'clearance', label: 'Clearance' },
  ];
  if (LANDING_ASSESSMENT_FLEETS.includes(fleet)) {
    tabs.push({ key: 'landingAssessment', label: 'Landing Assessment' });
  }
  if (role === 'CAPTAIN') {
    tabs.push({ key: 'citPrelim', label: 'CIT Preliminary' }, { key: 'citFinal', label: 'CIT Final' });
  }
  return tabs;
}

// Cabin attendants have no phase concept - the syllabus is signed off
// cumulatively across training flights rather than gated by phase. Ground
// School (the CASR 121 Initial/Conversion Training course-completion
// checklists, per the operator's explicit correction) uses the exact same
// GroundSchoolPanel pilots do - it's already fleet-agnostic, keyed off
// trainee.fleet/syllabusId rather than trainee.type. The Syllabus tab (the
// per-fleet Duty checklist, e.g. SA 541/542's Signing On/Pre-Flight
// Duties/etc. categories) uses the same SyllabusItemsList pilots do too -
// it already branches internally on isCabinAttendant to group by category
// instead of by phase, so it just needed to stop being hidden here.
const CA_TABS = [
  { key: 'groundSchool', label: 'Ground School' },
  { key: 'flights', label: 'Flights' },
  { key: 'discussion', label: 'Discussion List' },
  { key: 'ctl', label: 'Check to Line' },
  { key: 'clearance', label: 'Clearance' },
];

// Only the Dash 8 record has a Required Flights page.
const caTabs = (fleet) => (fleet === 'CA_DASH_8'
  ? [CA_TABS[0], { key: 'required', label: 'Required Flights' }, ...CA_TABS.slice(1)]
  : CA_TABS);

// One row: a label, a "x/y" (or "Complete"/"Not started" when there's no
// meaningful count) count, and a filled track - complete gets the success
// colour so a trainer can tell at a glance which phases are actually done
// rather than just close.
function ProgressBar({ label, done, total, complete }) {
  const isComplete = complete !== undefined ? complete : total > 0 && done === total;
  const pct = total > 0 ? Math.round((done / total) * 100) : (isComplete ? 100 : 0);
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
        <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
        <span style={{ color: isComplete ? 'var(--text-success)' : 'var(--text-secondary)' }}>
          {total > 0 ? `${done}/${total}` : (isComplete ? 'Complete' : 'Not started')}
        </span>
      </div>
      <div style={{ height: 6, borderRadius: 3, background: 'var(--border)', overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct}%`, borderRadius: 3, background: isComplete ? 'var(--text-success)' : 'var(--text-accent)' }} />
      </div>
    </div>
  );
}

// Ground School (a flat required-item list) plus one bar per phase found in
// the fleet's LOFT Package (Phase 1-3, item-by-item), plus Phase 4 (its own
// separate assessment form, not part of syllabus_items) - a single glance
// at where a pilot trainee actually stands, visible regardless of which tab
// is open. Cabin attendants have no phase concept (see CA_TABS above) so
// this is pilot-only.
function LoftProgressBars({ groundSchoolItems, syllabusItems, phaseCompletions, phase4Data }) {
  if (!groundSchoolItems || !syllabusItems || !phaseCompletions) return null;

  const gsRequired = groundSchoolItems.filter((i) => i.required && !i.details?.na);
  const gsDone = gsRequired.filter((i) => i.completedAt).length;

  const phaseNumbers = [...new Set(
    syllabusItems.filter((i) => i.section === 'SYLLABUS').map((i) => i.phase),
  )].sort((a, b) => a - b);

  const p4Items = phase4Data?.items || [];
  const p4Done = Object.values(phase4Data?.assessment?.itemResults || {}).filter((r) => r?.status).length;

  return (
    <div className="card">
      <div style={{ fontWeight: 500, marginBottom: 8 }}>LOFT progress</div>
      <ProgressBar label="Ground School" done={gsDone} total={gsRequired.length} />
      {phaseNumbers.map((phase) => {
        const required = syllabusItems.filter((i) => i.section === 'SYLLABUS' && i.phase === phase && i.required);
        const done = required.filter((i) => i.completedAt).length;
        const signedOff = !!phaseCompletions.find((c) => c.phase === phase)?.completedAt;
        return <ProgressBar key={phase} label={`Phase ${phase}`} done={done} total={required.length} complete={signedOff} />;
      })}
      <ProgressBar label="Phase 4" done={p4Done} total={p4Items.length} complete={!!phase4Data?.assessment?.completedAt} />
    </div>
  );
}

function approachTally(flights) {
  const counts = Object.fromEntries(APPROACH_TYPES.map((t) => [t, 0]));
  for (const f of flights) {
    for (const a of f.sectorDetails?.approaches || []) {
      if (a.type && counts[a.type] !== undefined) counts[a.type] += 1;
    }
  }
  return counts;
}

// How many LOFT flights have been conducted on each Dash 8 variant - only
// meaningful for a cabin attendant trainee on the CA_DASH_8 fleet (see
// DASH_8_VARIANTS in FlightRow.jsx).
function aircraftVariantTally(flights) {
  const counts = Object.fromEntries(DASH_8_VARIANTS.map((v) => [v, 0]));
  for (const f of flights) {
    const aircraft = f.sectorDetails?.aircraft;
    if (aircraft && counts[aircraft] !== undefined) counts[aircraft] += 1;
  }
  return counts;
}

function FlightsTab({ traineeId, trainee, flights, onFlightsChange, ctlCompleted }) {
  const { user } = useAuth();
  const [error, setError] = useState(null);
  const [newFlightDate, setNewFlightDate] = useState('');
  const [newFlightHours, setNewFlightHours] = useState('');
  const canCreateFlightRole = FLIGHT_CREATOR_ROLES.includes(user.role);
  const isCabinAttendant = trainee.type === 'CABIN_ATTENDANT';
  // Cabin attendant flights are logged one at a time - the current one must
  // be marked Completed before another can be added (mirrors the backend
  // check in POST /api/flights).
  const hasOpenFlight = isCabinAttendant && flights.some((f) => !f.locked && !f.archived);
  const canCreateFlight = canCreateFlightRole && !hasOpenFlight;

  async function createFlight(e) {
    e.preventDefault();
    setError(null);
    try {
      const created = await api.post('/api/flights', { traineeId, date: newFlightDate, hours: Number(newFlightHours) || 0 });
      setNewFlightDate('');
      setNewFlightHours('');
      onFlightsChange([created, ...flights]);
    } catch (err) { setError(err.message); }
  }

  async function archivePackage() {
    setError(null);
    try { onFlightsChange(await api.post(`/api/flights/trainee/${traineeId}/archive-package`)); }
    catch (err) { setError(err.message); }
  }

  async function unarchivePackage() {
    setError(null);
    try { onFlightsChange(await api.post(`/api/flights/trainee/${traineeId}/unarchive-package`)); }
    catch (err) { setError(err.message); }
  }

  const totalHours = flights.reduce((sum, f) => sum + Number(f.hours), 0);
  const tally = approachTally(flights);
  const isDash8Ca = isCabinAttendant && trainee.fleet === 'CA_DASH_8';
  const aircraftTally = isDash8Ca ? aircraftVariantTally(flights) : null;
  const finalisedFlights = flights.filter((f) => f.locked);
  const packageArchived = finalisedFlights.length > 0 && finalisedFlights.every((f) => f.archived);

  // LOFT numbers count up chronologically (LOFT 1 = earliest flight),
  // independent of the display order (flights are listed newest first).
  const loftNumberById = new Map(
    [...flights]
      .sort((a, b) => new Date(a.date) - new Date(b.date))
      .map((f, i) => [f.id, i + 1]),
  );

  return (
    <div>
      {isCabinAttendant && <CaProgress traineeId={traineeId} refreshKey={flights} />}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <div style={{ fontWeight: 500 }}>Flights</div>
          <ArchiveButton
            archived={packageArchived}
            canArchive={ctlCompleted}
            onArchive={archivePackage}
            onUnarchive={unarchivePackage}
          />
        </div>
        {!ctlCompleted && (
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
            This LOFT package can be archived as a whole once Check to Line is complete.
          </div>
        )}
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
          {isCabinAttendant
            ? `${flights.length} flight${flights.length === 1 ? '' : 's'}`
            : `${flights.length} flight${flights.length === 1 ? '' : 's'} · ${totalHours.toFixed(1)}h total`}
        </div>
        {isDash8Ca && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            {DASH_8_VARIANTS.map((v) => (
              <span key={v} className="badge" style={{ background: 'var(--surface-1)', color: 'var(--text-secondary)' }}>
                {v}: {aircraftTally[v]}
              </span>
            ))}
          </div>
        )}
        {!isCabinAttendant && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            {APPROACH_TYPES.map((t) => (
              <span key={t} className="badge" style={{ background: 'var(--surface-1)', color: 'var(--text-secondary)' }}>
                {t}: {tally[t]}
              </span>
            ))}
          </div>
        )}
        {canCreateFlightRole && hasOpenFlight && (
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
            Complete the current flight before adding another.
          </div>
        )}
        {canCreateFlight && (
          <form onSubmit={createFlight} style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'flex-end' }}>
            <div className="field" style={{ margin: 0, flex: 1 }}>
              <label>Date</label>
              <DateInput value={newFlightDate} onChange={(e) => setNewFlightDate(e.target.value)} required />
            </div>
            {!isCabinAttendant && (
              <div className="field" style={{ margin: 0, width: 100 }}>
                <label>Hours</label>
                <input type="number" step="0.1" value={newFlightHours} onChange={(e) => setNewFlightHours(e.target.value)} required />
              </div>
            )}
            <button type="submit" className="btn primary" style={{ padding: '10px 18px' }}>Add flight</button>
          </form>
        )}
        {error && <div className="error-text">{error}</div>}
      </div>
      {flights.length === 0 && <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No flights recorded yet.</div>}
      {flights.map((f) => (
        <FlightRow
          key={f.id}
          flight={f}
          trainee={trainee}
          loftNumber={loftNumberById.get(f.id)}
          onChange={(updated) => onFlightsChange(flights.map((x) => (x.id === updated.id ? updated : x)))}
          onDelete={() => onFlightsChange(flights.filter((x) => x.id !== f.id))}
        />
      ))}
    </div>
  );
}

export function TraineeDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [trainee, setTrainee] = useState(null);
  const [flights, setFlights] = useState([]);
  const [ctlCompleted, setCtlCompleted] = useState(false);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('flights');
  const [promoting, setPromoting] = useState(false);
  const [promoted, setPromoted] = useState(false);
  // null = not loaded yet for this trainee, used to gate the default-tab
  // computation below until real data has arrived.
  const [groundSchoolItems, setGroundSchoolItems] = useState(null);
  const [phaseCompletions, setPhaseCompletions] = useState(null);
  const [syllabusItems, setSyllabusItems] = useState(null);
  const [phase4Data, setPhase4Data] = useState(null);
  const defaultTabSetForId = useRef(null);

  function load() {
    api.get(`/api/trainees/${id}`).then(setTrainee).catch((e) => setError(e.message));
    api.get(`/api/flights?traineeId=${id}`).then(setFlights).catch(() => {});
    api.get(`/api/ctl/${id}`).then((d) => setCtlCompleted(!!d.form?.completedAt)).catch(() => {});
  }

  useEffect(load, [id]);
  // Changes filled in without signal have just been sent: show the real flights.
  useEffect(() => {
    window.addEventListener('loft:offline-synced', load);
    return () => window.removeEventListener('loft:offline-synced', load);
  }, [id]);

  useEffect(() => {
    setGroundSchoolItems(null);
    setPhaseCompletions(null);
    setSyllabusItems(null);
    setPhase4Data(null);
  }, [id]);

  // Ground school completeness and phase sign-off status drive which tab
  // opens by default (see the effect below) - only relevant for pilots,
  // since cabin attendants have neither concept.
  useEffect(() => {
    if (!trainee || trainee.type === 'CABIN_ATTENDANT') return;
    api.get(`/api/ground-school/trainee/${id}`).then(setGroundSchoolItems).catch(() => setGroundSchoolItems([]));
    api.get(`/api/syllabus/trainee/${id}/phase-completions`).then(setPhaseCompletions).catch(() => setPhaseCompletions([]));
    api.get(`/api/syllabus/trainee/${id}`).then(setSyllabusItems).catch(() => setSyllabusItems([]));
    api.get(`/api/phase4/${id}`).then(setPhase4Data).catch(() => setPhase4Data(null));
  }, [id, trainee?.type]);

  // Default tab follows the trainee's actual progress: Ground School until
  // every required item is ticked, then Flights, then Phase 4 once Phase 3
  // is signed off, then Check to Line once Phase 4 is signed off in Phase
  // Completion. Computed once per trainee visit (via the ref guard) so it
  // doesn't fight with the user's own tab clicks afterward.
  useEffect(() => {
    if (!trainee || defaultTabSetForId.current === id) return;

    if (trainee.type === 'CABIN_ATTENDANT') {
      defaultTabSetForId.current = id;
      return;
    }
    if (groundSchoolItems === null || phaseCompletions === null) return;

    const outstanding = groundSchoolItems.filter((i) => i.required && !i.completedAt && !i.details?.na);
    const phase3Done = phaseCompletions.find((c) => c.phase === 3)?.completedAt;
    const phase4Done = phaseCompletions.find((c) => c.phase === 4)?.completedAt;

    let defaultTab = 'groundSchool';
    if (outstanding.length === 0) defaultTab = 'flights';
    if (phase3Done) defaultTab = 'phase4';
    if (phase4Done) defaultTab = 'ctl';

    setTab(defaultTab);
    defaultTabSetForId.current = id;
  }, [trainee, groundSchoolItems, phaseCompletions, id]);

  async function addToCrewRoster() {
    setError(null);
    setPromoting(true);
    try {
      const crewMember = await api.post(`/api/trainees/${id}/promote-to-crew`);
      setPromoted(true);
      navigate(`/crew/${crewMember.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setPromoting(false);
    }
  }

  if (error) return <div className="error-text">{error}</div>;
  if (!trainee) return <div>Loading…</div>;

  const isCabinAttendant = trainee.type === 'CABIN_ATTENDANT';
  const tabs = isCabinAttendant ? caTabs(trainee.fleet) : pilotTabs(trainee.fleet, trainee.role);

  return (
    <div>
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 600 }}>{trainee.firstName} {trainee.lastName}</div>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              {formatFleet(trainee.fleet)} · {formatTraineeRole(trainee.role)}
              {!isCabinAttendant && ` · Phase ${trainee.phase}`}
              {!isCabinAttendant && ` · ${trainee.totalHours}h total`}
              {trainee.archived && <span className="badge warn" style={{ marginLeft: 8 }}>Archived</span>}
            </div>
          </div>
          {ADMIN_ROLES.includes(user.role) && ctlCompleted && !promoted && !trainee.archived && (
            <button onClick={addToCrewRoster} disabled={promoting}>{promoting ? 'Adding…' : 'Add to Crew roster'}</button>
          )}
        </div>
        {ADMIN_ROLES.includes(user.role) && !ctlCompleted && (
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
            Once Check to Line is complete, this trainee can be added to the ongoing Crew roster for recurrency tracking.
          </div>
        )}
      </div>

      {!isCabinAttendant && (
        <LoftProgressBars
          groundSchoolItems={groundSchoolItems}
          syllabusItems={syllabusItems}
          phaseCompletions={phaseCompletions}
          phase4Data={phase4Data}
        />
      )}

      <TabBar tabs={tabs} active={tab} onSelect={setTab} />

      {tab === 'syllabus' && !isCabinAttendant && <SyllabusItemsList trainee={trainee} section="SYLLABUS" />}
      {tab === 'discussion' && (isCabinAttendant ? <CaDiscussionList trainee={trainee} /> : <SyllabusItemsList trainee={trainee} section="DISCUSSION" />)}
      {tab === 'required' && isCabinAttendant && <CaRequiredFlights trainee={trainee} />}
      {tab === 'groundSchool' && <GroundSchoolPanel trainee={trainee} />}
      {tab === 'flights' && <FlightsTab traineeId={id} trainee={trainee} flights={flights} onFlightsChange={setFlights} ctlCompleted={ctlCompleted} />}
      {tab === 'phase4' && !isCabinAttendant && <Phase4Form traineeId={id} flights={flights} />}
      {tab === 'phase' && !isCabinAttendant && <PhaseCompletionPanel trainee={trainee} onTraineeChange={load} />}
      {tab === 'ctl' && <CtlForm traineeId={id} traineeType={trainee.type} fleet={trainee.fleet} onCompleted={load} />}
      {tab === 'clearance' && <ClearanceTab member={{ id: trainee.id, type: trainee.type, archived: trainee.archived }} apiBase={`/api/trainees/${id}`} />}
      {tab === 'landingAssessment' && !isCabinAttendant && <LandingAssessmentForm traineeId={id} fleet={trainee.fleet} />}
      {tab === 'citPrelim' && !isCabinAttendant && trainee.role === 'CAPTAIN' && (
        <CaptainInTrainingForm variant="PRELIMINARY" traineeId={id} crewMemberName={`${trainee.firstName} ${trainee.lastName}`} fleet={trainee.fleet} crewArchived={trainee.archived} />
      )}
      {tab === 'citFinal' && !isCabinAttendant && trainee.role === 'CAPTAIN' && (
        <CaptainInTrainingForm variant="FINAL" traineeId={id} crewMemberName={`${trainee.firstName} ${trainee.lastName}`} fleet={trainee.fleet} crewArchived={trainee.archived} />
      )}
    </div>
  );
}
