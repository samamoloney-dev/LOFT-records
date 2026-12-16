import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { formatDate, formatFleet, formatTraineeRole } from '../lib/format';
import { DateInput } from '../components/DateInput';

// Planning > Training Coordinator: suggested simulator dates for IPC and PC
// visits over the next 12 months. The rules are on the server
// (backend/src/lib/simPlanner.js). It lists only what still needs booking:
// accepting a suggestion, or adding a visit, fills the planned date on each
// pilot's profile and the visit moves to Planning > Planned Checks.

const FLEETS = ['DASH_8', 'FOKKER_100', 'METRO_23'];
const secondary = { fontSize: 12, color: 'var(--text-secondary)' };
const heading = { fontSize: 14, fontWeight: 600, margin: '0 0 8px' };
const line = { borderTop: '0.5px solid var(--border)', padding: '8px 0' };

const asUtc = (iso) => new Date(`${iso}T00:00:00Z`);
export const longDay = (iso) => new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(asUtc(iso));
const monthName = (iso) => new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(asUtc(iso));
export const kindLabel = (kind) => (kind === 'IPC' ? 'IPC/PC' : 'PC');

const ATTENTION_TEXT = {
  OVERDUE: (a) => `${kindLabel(a.kind)} was due by ${formatDate(a.latest)}`,
  NO_SLOT: (a) => `No free sim day before ${formatDate(a.latest)} (${kindLabel(a.kind)})`,
  NO_DATES: () => 'No IPC or PC date on record',
  NO_FLEET: () => 'No sim aircraft type on their profile',
};
export const FLAG_TEXT = { NO_PARTNER: 'Going alone', SAME_RANK: 'Same rank', UNUSUAL_DAYS: 'Not the usual days' };
// Going alone is the planned last resort, not a warning.
export const flagClass = (flag) => (flag === 'NO_PARTNER' ? 'badge' : 'badge warn');

const PilotLink = ({ id, name }) => <Link to={`/crew/${id}`}>{name}</Link>;

function VisitCard({ visit, busy, onAccept }) {
  const [editing, setEditing] = useState(false);
  const [day1, setDay1] = useState(visit.day1);
  const [day2, setDay2] = useState(visit.day2);

  return (
    <div style={line}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong style={{ fontSize: 14 }}>{longDay(visit.day1)} and {longDay(visit.day2)}</strong>
        <span className="badge">{formatFleet(visit.fleet)}</span>
        {visit.flags.map((f) => <span key={f} className={flagClass(f)}>{FLAG_TEXT[f]}</span>)}
      </div>
      {visit.pilots.map((p) => (
        <div key={`${p.crewMemberId}-${p.kind}`} style={{ fontSize: 13, marginTop: 4 }}>
          <PilotLink id={p.crewMemberId} name={p.name} />
          {' '}· {formatTraineeRole(p.rank)}{p.eitherSeat ? ' (either seat)' : ''} · {kindLabel(p.kind)}{p.training ? ' · in training' : ''}
          {p.latest && (
            <span style={secondary}> · latest {formatDate(p.latest)}{p.daysEarly > 0 ? ` · ${p.daysEarly} ${p.daysEarly === 1 ? 'day' : 'days'} early` : ''}</span>
          )}
          {p.late && <span className="badge fail" style={{ marginLeft: 6 }}>After latest date</span>}
        </div>
      ))}
      {!editing && (
        <button type="button" className="btn" style={{ marginTop: 8 }} disabled={busy} onClick={() => setEditing(true)}>Accept…</button>
      )}
      {editing && (
        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ width: 190 }}><span style={secondary}>Day 1</span>
            <DateInput value={day1} onChange={(e) => setDay1(e.target.value)} aria-label="Day 1" />
          </label>
          <label style={{ width: 190 }}><span style={secondary}>Day 2 (check)</span>
            <DateInput value={day2} onChange={(e) => setDay2(e.target.value)} aria-label="Day 2" />
          </label>
          <button type="button" className="btn primary" disabled={busy || !day1 || !day2} onClick={() => onAccept(visit, day1, day2)}>Save accepted dates</button>
          <button type="button" className="btn quiet" disabled={busy} onClick={() => { setEditing(false); setDay1(visit.day1); setDay2(visit.day2); }}>Cancel</button>
        </div>
      )}
    </div>
  );
}

const BOX_LABEL = { IPC: 'IPC', PC: 'Proficiency Check' };
const NO_PILOT = { id: '', kind: '' };

// A visit the user has chosen themselves: one or two pilots and both days.
function AddVisit({ pilots, busy, onAdd }) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState([NO_PILOT, NO_PILOT]);
  const [day1, setDay1] = useState('');
  const [day2, setDay2] = useState('');

  const reset = () => { setOpen(false); setChosen([NO_PILOT, NO_PILOT]); setDay1(''); setDay2(''); };
  if (!open) {
    return <button type="button" className="btn primary" style={{ marginBottom: '1rem' }} onClick={() => setOpen(true)}>Add a visit…</button>;
  }

  const byId = new Map(pilots.map((p) => [p.crewMemberId, p]));
  const first = byId.get(chosen[0].id);
  // An IPC unless the check day is too early to keep the expiry month.
  const kindFor = (p, kind) => kind || (day2 && p.ipcWindowOpens && day2 < p.ipcWindowOpens ? 'PC' : 'IPC');
  const members = chosen.filter((c) => byId.has(c.id)).map((c) => ({ pilot: byId.get(c.id), kind: kindFor(byId.get(c.id), c.kind) }));
  const set = (i, change) => setChosen((rows) => rows.map((row, n) => (n === i ? { ...row, ...change } : row)));

  return (
    <div className="card">
      <h3 style={heading}>Add a visit</h3>
      <div style={secondary}>Saving puts day 2 in each pilot's planned date box and lists the visit under Planned Checks.</div>
      {chosen.map((row, i) => {
        const pilot = byId.get(row.id);
        const options = pilots.filter((p) => p.fleet && (i === 0 || (first && p.fleet === first.fleet && p.crewMemberId !== first.crewMemberId)));
        const kind = pilot && kindFor(pilot, row.kind);
        return (
          <div key={i} style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label style={{ width: 300 }}>
              <span style={secondary}>{i === 0 ? 'First pilot' : 'Second pilot (optional)'}</span>
              <select
                value={row.id}
                onChange={(e) => (i === 0 ? setChosen([{ id: e.target.value, kind: '' }, NO_PILOT]) : set(i, { id: e.target.value, kind: '' }))}
              >
                <option value="">Choose a pilot</option>
                {options.map((p) => (
                  <option key={p.crewMemberId} value={p.crewMemberId}>
                    {p.name} · {formatFleet(p.fleet)} · {formatTraineeRole(p.rank)}{p.excluded ? ' · left out' : ''}
                  </option>
                ))}
              </select>
            </label>
            {pilot && (
              <label style={{ width: 120 }}>
                <span style={secondary}>Check</span>
                <select value={kind} onChange={(e) => set(i, { kind: e.target.value })}>
                  <option value="IPC">IPC/PC</option>
                  <option value="PC">PC</option>
                </select>
              </label>
            )}
          </div>
        );
      })}
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ width: 190 }}><span style={secondary}>Day 1</span>
          <DateInput value={day1} onChange={(e) => setDay1(e.target.value)} aria-label="Day 1 of the new visit" />
        </label>
        <label style={{ width: 190 }}><span style={secondary}>Day 2 (check)</span>
          <DateInput value={day2} onChange={(e) => setDay2(e.target.value)} aria-label="Day 2 of the new visit" />
        </label>
      </div>
      {members.map(({ pilot, kind }) => {
        const existing = pilot.planned.find((d) => d.kind === kind);
        const late = day2 && pilot.latest && day2 > pilot.latest;
        const gone = day2 && pilot.lastDay && day2 > pilot.lastDay;
        return (
          <div key={pilot.crewMemberId} style={{ fontSize: 13, color: 'var(--text-danger)', marginTop: 6 }}>
            {late && <div>{pilot.name}: day 2 is after their latest date of {formatDate(pilot.latest)}.</div>}
            {gone && <div>{pilot.name}: day 2 is after their last day, {formatDate(pilot.lastDay)}.</div>}
            {existing && day2 && existing.date !== day2 && (
              <div>{pilot.name}: this replaces the planned {BOX_LABEL[kind]} date of {formatDate(existing.date)}.</div>
            )}
          </div>
        );
      })}
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <button
          type="button" className="btn primary" disabled={busy || !members.length || !day1 || !day2}
          onClick={async () => {
            const saved = await onAdd({
              fleet: members[0].pilot.fleet, day1, day2,
              pilots: members.map((m) => ({ crewMemberId: m.pilot.crewMemberId, kind: m.kind })),
            });
            if (saved) reset();
          }}
        >
          Save visit
        </button>
        <button type="button" className="btn quiet" disabled={busy} onClick={reset}>Cancel</button>
      </div>
    </div>
  );
}

export function TrainingCoordinatorSection() {
  const [data, setData] = useState(null);
  const [fleet, setFleet] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [showPilots, setShowPilots] = useState(false);

  const load = () => api.get('/api/coordinator').then(setData);
  useEffect(() => { load().catch((e) => setError(e.message)); }, []);

  // Every change is followed by a fresh plan, as one change can move others.
  async function act(change) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await change();
      await load();
      return true;
    } catch (err) { setError(err.message); return false; } finally { setBusy(false); }
  }

  const saveSetting = (id, settings) => act(() => api.patch(`/api/coordinator/pilots/${id}`, settings));
  const add = async (visit) => {
    const saved = await act(() => api.post('/api/coordinator/visits', visit));
    if (saved) setNotice(`Saved. The visit on ${longDay(visit.day1)} and ${longDay(visit.day2)} is now under Planned Checks.`);
    return saved;
  };
  const accept = (visit, day1, day2) => add({
    fleet: visit.fleet, day1, day2, pilots: visit.pilots.map((p) => ({ crewMemberId: p.crewMemberId, kind: p.kind })),
  });
  const leaveOut = (p) => {
    if (!window.confirm(`Leave ${p.name} out of the Training Coordinator? They get no suggested sim dates until you put them back. Their due dates are still tracked everywhere else.`)) return;
    saveSetting(p.crewMemberId, { excluded: true });
  };
  if (!data) {
    return error ? <div className="error-text">{error}</div> : <div style={secondary}>Working out suggested dates…</div>;
  }

  const inFleet = (row) => !fleet || row.fleet === fleet;
  const visits = data.visits.filter((v) => v.source === 'suggested' && inFleet(v));
  const booked = data.visits.filter((v) => v.source !== 'suggested' && inFleet(v));
  const attention = data.attention.filter(inFleet);
  const pilots = data.pilots.filter(inFleet).slice().sort((a, b) => FLEETS.indexOf(a.fleet) - FLEETS.indexOf(b.fleet) || a.name.localeCompare(b.name));
  const included = pilots.filter((p) => !p.excluded);
  const leftOut = pilots.filter((p) => p.excluded);
  const byId = new Map(pilots.map((p) => [p.crewMemberId, p]));
  const toConfirm = included.filter((p) => p.ipcNeedsConfirm);
  // Only those with nothing to count from need a date typed in.
  const trainees = included.filter((p) => p.training && !p.lastCheck);
  const leaving = included.filter((p) => p.lastDay);
  const bookedAfter = (p) => data.visits.filter((v) => v.source !== 'suggested'
    && v.pilots.some((m) => m.crewMemberId === p.crewMemberId && m.afterLastDay));
  const months = [...new Set(visits.map((v) => monthName(v.day1)))];

  return (
    <div>
      <div style={{ ...secondary, marginBottom: 10 }}>
        Sim visits still to be booked over the next 12 months, worked out from the IPC and PC dates in the system. Suggestions change nothing.
        Accepting one, or adding a visit of your own, moves it to Planned Checks and puts the check day (day 2) in each pilot's planned
        date box. It does not book the sim.
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: '1rem' }}>
        <label htmlFor="coordinator-fleet" style={secondary}>Aircraft</label>
        <select id="coordinator-fleet" value={fleet} onChange={(e) => setFleet(e.target.value)} style={{ width: 180 }}>
          <option value="">All types</option>
          {FLEETS.map((f) => <option key={f} value={f}>{formatFleet(f)}</option>)}
        </select>
      </div>
      {error && <div className="error-text" role="alert" style={{ marginBottom: 8 }}>{error}</div>}
      {notice && <div role="status" style={{ fontSize: 13, marginBottom: 8 }}>{notice}</div>}
      <div><AddVisit pilots={data.pilots.slice().sort((a, b) => a.name.localeCompare(b.name))} busy={busy} onAdd={add} /></div>
      {booked.length > 0 && (
        <div style={{ ...secondary, marginBottom: '1rem' }}>
          {booked.length} booked {booked.length === 1 ? 'visit is' : 'visits are'} listed under Planned Checks, not here.
        </div>
      )}

      {toConfirm.length > 0 && (
        <div className="card">
          <h3 style={heading}>IPC months to confirm</h3>
          {toConfirm.map((p) => (
            <div key={p.crewMemberId} style={{ ...line, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
              <span><PilotLink id={p.crewMemberId} name={p.name} /> flew an IPC on {formatDate(p.lastIpc)}. Valid to <strong>{formatDate(p.ipcValidTo)}</strong>?</span>
              <button type="button" className="btn" disabled={busy} onClick={() => saveSetting(p.crewMemberId, { ipcValidTo: p.ipcValidTo })}>Confirm</button>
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
              {byId.has(a.crewMemberId) && (
                <button type="button" className="btn quiet" style={{ marginLeft: 8 }} disabled={busy} onClick={() => leaveOut(byId.get(a.crewMemberId))}>Leave out</button>
              )}
            </div>
          ))}
        </div>
      )}

      {trainees.length > 0 && (
        <div className="card">
          <h3 style={heading}>Pilots in training with no check on record</h3>
          <div style={secondary}>Enter the earliest date each can go to the sim for their first IPC. Without one they are not given a date.</div>
          {trainees.map((p) => (
            <div key={p.crewMemberId} style={{ ...line, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
              <span style={{ minWidth: 240 }}>
                <PilotLink id={p.crewMemberId} name={p.name} /> · {formatFleet(p.fleet)} · {formatTraineeRole(p.rank)}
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

      {leaving.length > 0 && (
        <div className="card">
          <h3 style={heading}>Leaving ({leaving.length})</h3>
          <div style={secondary}>Only what falls due by their last day is planned.</div>
          {leaving.map((p) => (
            <div key={p.crewMemberId} style={{ ...line, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
              <span style={{ minWidth: 240 }}>
                <PilotLink id={p.crewMemberId} name={p.name} /> · {formatFleet(p.fleet)} · last day {formatDate(p.lastDay)}
              </span>
              <button type="button" className="btn quiet" disabled={busy} onClick={() => saveSetting(p.crewMemberId, { lastDay: null })}>Not leaving</button>
              {p.lastDay < data.today && <span style={{ color: 'var(--text-danger)' }}>Their last day has passed: archive their profile.</span>}
              {bookedAfter(p).map((v) => (
                <span key={`${v.day1}-${v.day2}`} style={{ color: 'var(--text-danger)' }}>Booked after their last day: {longDay(v.day2)}</span>
              ))}
            </div>
          ))}
        </div>
      )}

      {months.length === 0 && <div className="card" style={secondary}>No sim visits waiting to be booked.</div>}
      {months.map((month) => (
        <div key={month} className="card">
          <h3 style={heading}>{month}</h3>
          {visits.filter((v) => monthName(v.day1) === month).map((v) => (
            <VisitCard
              key={`${v.source}-${v.fleet}-${v.day1}-${v.day2}-${v.pilots.map((p) => p.crewMemberId).join('-')}`}
              visit={v} busy={busy} onAccept={accept}
            />
          ))}
        </div>
      ))}

      {leftOut.length > 0 && (
        <div className="card">
          <h3 style={heading}>Left out ({leftOut.length})</h3>
          <div style={secondary}>They arrange their own sim visits and get no suggested dates. Their due dates are still tracked everywhere else.</div>
          {leftOut.map((p) => (
            <div key={p.crewMemberId} style={{ ...line, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
              <span style={{ minWidth: 240 }}><PilotLink id={p.crewMemberId} name={p.name} /> · {formatFleet(p.fleet)} · {formatTraineeRole(p.rank)}</span>
              <button type="button" className="btn quiet" disabled={busy} onClick={() => saveSetting(p.crewMemberId, { excluded: false })}>Put back</button>
            </div>
          ))}
        </div>
      )}

      <div className="card">
        <button type="button" className="btn" onClick={() => setShowPilots((s) => !s)} aria-expanded={showPilots}>
          {showPilots ? 'Hide pilot details' : 'Pilot details (IPC month, seat, last day, leave out)'}
        </button>
        {showPilots && (
          <div style={{ marginTop: 8 }}>
            <div style={secondary}>
              The IPC month is filled in as 12 months from the end of the month of the last IPC. Change it for anyone who renewed early and kept an earlier month.
            </div>
            {included.map((p) => (
              <div key={p.crewMemberId} style={{ ...line, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
                <span style={{ minWidth: 240 }}>
                  <PilotLink id={p.crewMemberId} name={p.name} /> · {formatFleet(p.fleet)} · {formatTraineeRole(p.rank)}
                  <span style={{ ...secondary, display: 'block' }}>
                    {p.lastIpc ? `Last IPC ${formatDate(p.lastIpc)}` : 'No IPC on record'}
                    {p.nextKind && p.latest ? ` · next ${kindLabel(p.nextKind)} by ${formatDate(p.latest)}` : ''}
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
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span style={secondary}>Last day, if leaving</span>
                  <span style={{ width: 180, display: 'inline-block' }}>
                    <DateInput
                      key={p.lastDay || 'none'} defaultValue={p.lastDay || ''} disabled={busy} aria-label={`Last day for ${p.name}`}
                      onBlur={(e) => { if ((e.target.value || null) !== p.lastDay) saveSetting(p.crewMemberId, { lastDay: e.target.value || null }); }}
                    />
                  </span>
                </label>
                <button type="button" className="btn quiet" style={{ marginLeft: 'auto' }} disabled={busy} onClick={() => leaveOut(p)}>Leave out</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
