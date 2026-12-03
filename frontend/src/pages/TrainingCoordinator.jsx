import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { formatDate, formatFleet, formatTraineeRole } from '../lib/format';
import { DateInput } from '../components/DateInput';

// Planning > Training Coordinator: suggested simulator dates for IPC and PC
// visits over the next 12 months. The rules are on the server
// (backend/src/lib/simPlanner.js). Suggestions only - nothing here changes a
// crew profile or its planned dates.

const FLEETS = ['DASH_8', 'FOKKER_100', 'METRO_23'];
const secondary = { fontSize: 12, color: 'var(--text-secondary)' };
const heading = { fontSize: 14, fontWeight: 600, margin: '0 0 8px' };
const line = { borderTop: '0.5px solid var(--border)', padding: '8px 0' };

const asUtc = (iso) => new Date(`${iso}T00:00:00Z`);
const longDay = (iso) => new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(asUtc(iso));
const monthName = (iso) => new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(asUtc(iso));
const kindLabel = (kind) => (kind === 'IPC' ? 'IPC/PC' : 'PC');

const ATTENTION_TEXT = {
  OVERDUE: (a) => `${kindLabel(a.kind)} was due by ${formatDate(a.latest)}`,
  NO_SLOT: (a) => `No free sim day before ${formatDate(a.latest)} (${kindLabel(a.kind)})`,
  NO_DATES: () => 'No IPC or PC date on record',
  NO_FLEET: () => 'No sim aircraft type on their profile',
};
const FLAG_TEXT = { NO_PARTNER: 'No partner', SAME_RANK: 'Same rank', UNUSUAL_DAYS: 'Not the usual days' };
const SOURCE = {
  suggested: { label: 'Suggested', tone: '' },
  accepted: { label: 'Accepted', tone: 'pass' },
  planned: { label: 'Planned on profile', tone: 'pass' },
};

const PilotLink = ({ id, name }) => <Link to={`/crew/${id}`}>{name}</Link>;

function VisitCard({ visit, busy, onAccept, onRemove }) {
  const [editing, setEditing] = useState(false);
  const [day1, setDay1] = useState(visit.day1);
  const [day2, setDay2] = useState(visit.day2);

  return (
    <div style={line}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong style={{ fontSize: 14 }}>{longDay(visit.day1)} and {longDay(visit.day2)}</strong>
        <span className="badge">{formatFleet(visit.fleet)}</span>
        <span className={`badge ${SOURCE[visit.source].tone}`}>{SOURCE[visit.source].label}</span>
        {visit.flags.map((f) => <span key={f} className="badge warn">{FLAG_TEXT[f]}</span>)}
      </div>
      {visit.pilots.map((p) => (
        <div key={`${p.crewMemberId}-${p.kind}`} style={{ fontSize: 13, marginTop: 4 }}>
          <PilotLink id={p.crewMemberId} name={p.name} />
          {' '}· {formatTraineeRole(p.rank)}{p.eitherSeat ? ' (either seat)' : ''} · {kindLabel(p.kind)}{p.training ? ' · in training' : ''}
          {p.latest && !p.training && (
            <span style={secondary}> · latest {formatDate(p.latest)}{p.daysEarly > 0 ? ` · ${p.daysEarly} ${p.daysEarly === 1 ? 'day' : 'days'} early` : ''}</span>
          )}
          {p.late && <span className="badge fail" style={{ marginLeft: 6 }}>After latest date</span>}
        </div>
      ))}
      {visit.source === 'accepted' && (
        <div style={{ ...secondary, marginTop: 4, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {visit.acceptedByName && <span>Accepted by {visit.acceptedByName}</span>}
          <button type="button" disabled={busy} onClick={() => onRemove(visit)}>Remove</button>
        </div>
      )}
      {visit.source === 'suggested' && !editing && (
        <button type="button" style={{ marginTop: 6 }} disabled={busy} onClick={() => setEditing(true)}>Accept…</button>
      )}
      {visit.source === 'suggested' && editing && (
        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ width: 190 }}><span style={secondary}>Day 1</span>
            <DateInput value={day1} onChange={(e) => setDay1(e.target.value)} aria-label="Day 1" />
          </label>
          <label style={{ width: 190 }}><span style={secondary}>Day 2 (check)</span>
            <DateInput value={day2} onChange={(e) => setDay2(e.target.value)} aria-label="Day 2" />
          </label>
          <button type="button" className="primary" disabled={busy || !day1 || !day2} onClick={() => onAccept(visit, day1, day2)}>Save accepted dates</button>
          <button type="button" disabled={busy} onClick={() => { setEditing(false); setDay1(visit.day1); setDay2(visit.day2); }}>Cancel</button>
        </div>
      )}
    </div>
  );
}

export function TrainingCoordinatorSection() {
  const [data, setData] = useState(null);
  const [fleet, setFleet] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [showPilots, setShowPilots] = useState(false);

  const load = () => api.get('/api/coordinator').then(setData);
  useEffect(() => { load().catch((e) => setError(e.message)); }, []);

  // Every change is followed by a fresh plan, as one change can move others.
  async function act(change) {
    setError(null);
    setBusy(true);
    try {
      await change();
      await load();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  const saveSetting = (id, settings) => act(() => api.patch(`/api/coordinator/pilots/${id}`, settings));
  const accept = (visit, day1, day2) => act(() => api.post('/api/coordinator/visits', {
    fleet: visit.fleet, day1, day2, pilots: visit.pilots.map((p) => ({ crewMemberId: p.crewMemberId, kind: p.kind })),
  }));
  const remove = (visit) => {
    if (!window.confirm(`Remove the accepted visit on ${longDay(visit.day1)} and ${longDay(visit.day2)}?`)) return;
    act(() => api.delete(`/api/coordinator/visits/${visit.id}`));
  };

  if (!data) {
    return error ? <div className="error-text">{error}</div> : <div style={secondary}>Working out suggested dates…</div>;
  }

  const inFleet = (row) => !fleet || row.fleet === fleet;
  const visits = data.visits.filter(inFleet);
  const attention = data.attention.filter(inFleet);
  const pilots = data.pilots.filter(inFleet).slice().sort((a, b) => FLEETS.indexOf(a.fleet) - FLEETS.indexOf(b.fleet) || a.name.localeCompare(b.name));
  const toConfirm = pilots.filter((p) => p.ipcNeedsConfirm);
  const trainees = pilots.filter((p) => p.training);
  const months = [...new Set(visits.map((v) => monthName(v.day1)))];

  return (
    <div>
      <div style={{ ...secondary, marginBottom: 10 }}>
        Suggested simulator dates for the next 12 months, worked out from the IPC and PC dates in the system. They are suggestions only:
        nothing here changes a crew profile, so enter the planned dates there once the sim is booked.
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: '1rem' }}>
        <label htmlFor="coordinator-fleet" style={secondary}>Aircraft</label>
        <select id="coordinator-fleet" value={fleet} onChange={(e) => setFleet(e.target.value)} style={{ width: 180 }}>
          <option value="">All types</option>
          {FLEETS.map((f) => <option key={f} value={f}>{formatFleet(f)}</option>)}
        </select>
      </div>
      {error && <div className="error-text" role="alert" style={{ marginBottom: 8 }}>{error}</div>}

      {toConfirm.length > 0 && (
        <div className="card">
          <h3 style={heading}>IPC months to confirm</h3>
          {toConfirm.map((p) => (
            <div key={p.crewMemberId} style={{ ...line, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
              <span><PilotLink id={p.crewMemberId} name={p.name} /> flew an IPC on {formatDate(p.lastIpc)}. Valid to <strong>{formatDate(p.ipcValidTo)}</strong>?</span>
              <button type="button" disabled={busy} onClick={() => saveSetting(p.crewMemberId, { ipcValidTo: p.ipcValidTo })}>Confirm</button>
              <span style={secondary}>If not, change it under Pilot details below.</span>
            </div>
          ))}
        </div>
      )}

      {attention.length > 0 && (
        <div className="card">
          <h3 style={heading}>Needs your attention ({attention.length})</h3>
          {attention.map((a) => (
            <div key={a.crewMemberId} style={{ ...line, fontSize: 13 }}>
              <PilotLink id={a.crewMemberId} name={a.name} /> · {formatFleet(a.fleet)} · <span style={{ color: 'var(--text-danger)' }}>{ATTENTION_TEXT[a.reason](a)}</span>
            </div>
          ))}
        </div>
      )}

      {trainees.length > 0 && (
        <div className="card">
          <h3 style={heading}>Pilots in training</h3>
          <div style={secondary}>Enter the earliest date each can go to the sim. Without one they are not given a date.</div>
          {trainees.map((p) => (
            <div key={p.crewMemberId} style={{ ...line, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
              <span style={{ minWidth: 240 }}>
                <PilotLink id={p.crewMemberId} name={p.name} /> · {formatFleet(p.fleet)} · {formatTraineeRole(p.rank)}
                {p.lastCheck && <span style={secondary}> · last check {formatDate(p.lastCheck)}, next by {formatDate(p.latest)}</span>}
              </span>
              <div style={{ width: 190 }}>
                <DateInput
                  key={p.readyFrom || 'none'} defaultValue={p.readyFrom || ''} disabled={busy} aria-label={`Earliest sim date for ${p.name}`}
                  onBlur={(e) => saveSetting(p.crewMemberId, { readyFrom: e.target.value || null })}
                />
              </div>
              {!p.readyFrom && <span className="badge warn">Waiting</span>}
            </div>
          ))}
        </div>
      )}

      {months.length === 0 && <div className="card" style={secondary}>No sim visits to show.</div>}
      {months.map((month) => (
        <div key={month} className="card">
          <h3 style={heading}>{month}</h3>
          {visits.filter((v) => monthName(v.day1) === month).map((v) => (
            <VisitCard
              key={`${v.source}-${v.fleet}-${v.day1}-${v.day2}-${v.pilots.map((p) => p.crewMemberId).join('-')}`}
              visit={v} busy={busy} onAccept={accept} onRemove={remove}
            />
          ))}
        </div>
      ))}

      <div className="card">
        <button type="button" onClick={() => setShowPilots((s) => !s)} aria-expanded={showPilots}>
          {showPilots ? 'Hide pilot details' : 'Pilot details (IPC month and seat)'}
        </button>
        {showPilots && (
          <div style={{ marginTop: 8 }}>
            <div style={secondary}>
              The IPC month is filled in as 12 months from the end of the month of the last IPC. Change it for anyone who renewed early and kept an earlier month.
            </div>
            {pilots.map((p) => (
              <div key={p.crewMemberId} style={{ ...line, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
                <span style={{ minWidth: 240 }}>
                  <PilotLink id={p.crewMemberId} name={p.name} /> · {formatFleet(p.fleet)} · {formatTraineeRole(p.rank)}
                  <span style={{ ...secondary, display: 'block' }}>
                    {p.lastIpc ? `Last IPC ${formatDate(p.lastIpc)}` : 'No IPC on record'}
                    {p.nextKind && !p.training ? ` · next ${kindLabel(p.nextKind)} by ${formatDate(p.latest)}` : ''}
                  </span>
                </span>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span style={secondary}>IPC valid to</span>
                  <span style={{ width: 180, display: 'inline-block' }}>
                    <DateInput
                      key={p.ipcValidTo || 'none'} defaultValue={p.ipcValidTo || ''} disabled={busy || !p.lastIpc} aria-label={`IPC valid to for ${p.name}`}
                      onBlur={(e) => saveSetting(p.crewMemberId, { ipcValidTo: e.target.value || null })}
                    />
                  </span>
                </label>
                {p.rank === 'CAPTAIN' && (
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      type="checkbox" style={{ width: 'auto' }} checked={p.eitherSeat} disabled={busy}
                      onChange={(e) => saveSetting(p.crewMemberId, { eitherSeat: e.target.checked })}
                    />
                    Either seat
                  </label>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
