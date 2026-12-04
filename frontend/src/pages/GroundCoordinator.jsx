import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { formatDate, formatFleet } from '../lib/format';
import { DateInput } from '../components/DateInput';
import { longDay } from './TrainingCoordinator';

// Planning > Training Coordinator > Ground courses: suggested session dates for
// Emergency Procedures, Smoke & Fire and F100 Slide over the next 12 months.
// The rules are on the server (backend/src/lib/groundPlanner.js). It lists only
// what still needs booking: an accepted session moves to Planned Checks.

const secondary = { fontSize: 12, color: 'var(--text-secondary)' };
const heading = { fontSize: 14, fontWeight: 600, margin: '0 0 8px' };
const line = { borderTop: '0.5px solid var(--border)', padding: '8px 0' };
const row = { ...line, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 };
const FIRST_SHOWN = 8;

const monthName = (iso) => new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
const who = (p) => `${p.type === 'PILOT' ? 'Pilot' : 'Cabin attendant'} · ${p.fleets.map(formatFleet).join(', ') || 'No aircraft type'}`;

const PersonLink = ({ id, name }) => <Link to={`/crew/${id}`}>{name}</Link>;

function attentionText(a, courses) {
  const course = courses[a.course].label;
  if (a.reason === 'OVERDUE') return `${course} was due ${formatDate(a.due)}`;
  if (a.reason === 'NO_DAY') return `No usual day left before ${course} is due on ${formatDate(a.due)}`;
  if (a.reason === 'NO_DATE') return `No ${course} date on record`;
  return 'No aircraft type on their profile';
}

function Badges({ session, courses }) {
  const total = session.people.length + session.canAdd.length;
  return (
    <>
      {session.flags.includes('BELOW_MIN') && <span className="badge warn">Below minimum ({total} of {courses[session.course].min})</span>}
      {session.flags.includes('SHARED_DAY') && <span className="badge warn">Same day as another session</span>}
    </>
  );
}

function PersonLine({ p }) {
  return (
    <>
      <PersonLink id={p.crewMemberId} name={p.name} />
      <span style={secondary}>
        {who(p)}
        {p.due ? ` · due ${formatDate(p.due)}` : ''}
        {p.daysEarly > 0 ? ` · ${p.daysEarly} ${p.daysEarly === 1 ? 'day' : 'days'} early` : ''}
      </span>
      {p.late && <span className="badge fail">After due date</span>}
      {p.afterLastDay && <span className="badge fail">After their last day</span>}
    </>
  );
}

function SessionCard({ session, courses, groups, busy, onAccept, onEpFleet }) {
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState(session.day);
  const [chosen, setChosen] = useState(() => new Set(session.people.map((p) => p.crewMemberId)));

  const toggle = (id) => setChosen((before) => {
    const next = new Set(before);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const close = () => { setEditing(false); setDate(session.day); setChosen(new Set(session.people.map((p) => p.crewMemberId))); };
  const afterDue = session.people.filter((p) => chosen.has(p.crewMemberId) && p.due && date > p.due);

  return (
    <div style={line}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong style={{ fontSize: 14 }}>{longDay(session.day)}</strong>
        <span className="badge course">{courses[session.course].label}</span>
        <span style={secondary}>{groups[session.group]}</span>
        <Badges session={session} courses={courses} />
      </div>
      {session.people.map((p) => (
        <div key={p.crewMemberId} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 13, marginTop: 4 }}>
          {editing && (
            <input
              type="checkbox" style={{ width: 'auto' }} checked={chosen.has(p.crewMemberId)}
              onChange={() => toggle(p.crewMemberId)} aria-label={`Include ${p.name}`}
            />
          )}
          <PersonLine p={p} />
          {p.bothTypes && (
            <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span style={secondary}>EP session</span>
              <select
                value={session.group === 'CA_DASH_8' ? 'DASH_8' : 'FOKKER_100'} disabled={busy} style={{ width: 150, padding: '4px 8px' }}
                onChange={(e) => onEpFleet(p, e.target.value)}
              >
                <option value="FOKKER_100">Fokker 100</option>
                <option value="DASH_8">Dash 8</option>
              </select>
            </label>
          )}
        </div>
      ))}
      {!editing && (
        <button type="button" className="btn" style={{ marginTop: 8 }} disabled={busy} onClick={() => setEditing(true)}>Accept…</button>
      )}
      {editing && (
        <div style={{ marginTop: 8 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label style={{ width: 190 }}><span style={secondary}>Session date</span>
              <DateInput value={date} onChange={(e) => setDate(e.target.value)} aria-label="Session date" />
            </label>
            <button
              type="button" className="btn primary" disabled={busy || !date || !chosen.size}
              onClick={() => onAccept({ course: session.course, group: session.group, day: date, people: [...chosen] })}
            >
              Save session ({chosen.size})
            </button>
            <button type="button" className="btn quiet" disabled={busy} onClick={close}>Cancel</button>
          </div>
          {afterDue.length > 0 && (
            <div style={{ fontSize: 13, color: 'var(--text-danger)', marginTop: 6 }}>
              That date is after the due date for {afterDue.map((p) => p.name).join(', ')}.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function GroundCoordinator() {
  const [data, setData] = useState(null);
  const [course, setCourse] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [allAttention, setAllAttention] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [search, setSearch] = useState('');

  const load = () => api.get('/api/coordinator/ground').then(setData);
  useEffect(() => { load().catch((e) => setError(e.message)); }, []);

  // Every change is followed by a fresh plan, as one change can move others.
  async function act(change, done) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await change();
      await load();
      if (done) setNotice(done);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  if (!data) {
    return error ? <div className="error-text">{error}</div> : <div style={secondary}>Working out suggested dates…</div>;
  }

  const { courses, groups } = data;
  const byId = new Map(data.people.map((p) => [p.crewMemberId, p]));
  const inCourse = (x) => !course || x.course === course;
  const suggested = data.sessions.filter((s) => s.source === 'suggested' && inCourse(s));
  const booked = data.sessions.filter((s) => s.source !== 'suggested' && inCourse(s));
  const joinable = booked.filter((s) => s.canAdd.length);
  const attention = data.attention.filter(inCourse);
  const months = [...new Set(suggested.map((s) => monthName(s.day)))];
  const leftOut = data.people.filter((p) => p.excluded);
  const leaving = data.people.filter((p) => p.lastDay && !p.excluded);
  const found = data.people
    .filter((p) => !p.excluded && p.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));

  const saveSetting = (id, settings) => act(() => api.patch(`/api/coordinator/ground/people/${id}`, settings));
  const accept = (session) => act(
    () => api.post('/api/coordinator/ground/sessions', session),
    `Saved. The ${courses[session.course].label} session on ${longDay(session.day)} is now under Planned Checks.`,
  );
  const addTo = (session, p) => act(
    // A session made only of dates typed on profiles is saved as one with the
    // newcomer in it.
    () => (session.id
      ? api.post(`/api/coordinator/ground/sessions/${session.id}/people`, { crewMemberId: p.crewMemberId })
      : api.post('/api/coordinator/ground/sessions', {
        course: session.course, group: session.group, day: session.day,
        people: [...session.people.map((m) => m.crewMemberId), p.crewMemberId],
      })),
    `${p.name} added to the session on ${longDay(session.day)}.`,
  );
  const leaveOut = (p) => {
    if (!window.confirm(`Leave ${p.name} out of ground course planning? They get no suggested dates until you put them back. Their due dates are still tracked everywhere else.`)) return;
    saveSetting(p.crewMemberId, { excluded: true });
  };

  return (
    <div>
      <div style={{ ...secondary, marginBottom: 12 }}>
        Ground sessions still to be booked over the next 12 months. Suggestions change nothing. Accepting one moves it to Planned
        Checks and puts the date in each person's planned date box. It does not book a room or instructor.
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap' }}>
        <label htmlFor="ground-course" style={secondary}>Course</label>
        <select id="ground-course" value={course} onChange={(e) => setCourse(e.target.value)} style={{ width: 240 }}>
          <option value="">All three</option>
          {Object.entries(courses).map(([key, c]) => <option key={key} value={key}>{c.label}</option>)}
        </select>
      </div>
      {error && <div className="error-text" role="alert" style={{ marginBottom: 8 }}>{error}</div>}
      {notice && <div role="status" style={{ fontSize: 13, marginBottom: 8 }}>{notice}</div>}
      {booked.length > 0 && (
        <div style={{ ...secondary, marginBottom: '1rem' }}>
          {booked.length} booked {booked.length === 1 ? 'session is' : 'sessions are'} listed under Planned Checks, not here.
        </div>
      )}

      {joinable.length > 0 && (
        <div className="card">
          <h3 style={heading}>Room in booked sessions</h3>
          {joinable.flatMap((s) => s.canAdd.map((p) => (
            <div key={`${s.course}-${s.day}-${p.crewMemberId}`} style={row}>
              <span style={{ flex: '1 1 300px' }}>
                <PersonLink id={p.crewMemberId} name={p.name} /> can join {courses[s.course].label} on {longDay(s.day)}
                <span style={secondary}> · due {formatDate(p.due)}</span>
              </span>
              <button type="button" className="btn" disabled={busy} onClick={() => addTo(s, p)}>Add</button>
            </div>
          )))}
        </div>
      )}

      {attention.length > 0 && (
        <div className="card">
          <h3 style={heading}>Needs your attention ({attention.length})</h3>
          {(allAttention ? attention : attention.slice(0, FIRST_SHOWN)).map((a) => (
            <div key={`${a.crewMemberId}-${a.course}-${a.reason}`} style={row}>
              <span style={{ flex: '1 1 300px' }}>
                <PersonLink id={a.crewMemberId} name={a.name} /> · <span style={{ color: 'var(--text-danger)' }}>{attentionText(a, courses)}</span>
              </span>
              {byId.has(a.crewMemberId) && (
                <button type="button" className="btn quiet" disabled={busy} onClick={() => leaveOut(byId.get(a.crewMemberId))}>Leave out</button>
              )}
            </div>
          ))}
          {attention.length > FIRST_SHOWN && (
            <button type="button" className="btn quiet" onClick={() => setAllAttention((v) => !v)}>
              {allAttention ? 'Show fewer' : `Show all ${attention.length}`}
            </button>
          )}
        </div>
      )}

      {months.length === 0 && <div className="card" style={secondary}>No ground sessions waiting to be booked.</div>}
      {months.map((month) => (
        <div key={month} className="card">
          <h3 style={heading}>{month}</h3>
          {suggested.filter((s) => monthName(s.day) === month).map((s) => (
            <SessionCard
              key={`${s.course}-${s.group}-${s.day}-${s.people.map((p) => p.crewMemberId).join('-')}`}
              session={s} courses={courses} groups={groups} busy={busy} onAccept={accept}
              onEpFleet={(p, epFleet) => saveSetting(p.crewMemberId, { epFleet })}
            />
          ))}
        </div>
      ))}

      {leaving.length > 0 && (
        <div className="card">
          <h3 style={heading}>Leaving ({leaving.length})</h3>
          <div style={secondary}>Only what falls due by their last day is planned.</div>
          {leaving.map((p) => (
            <div key={p.crewMemberId} style={row}>
              <span style={{ flex: '1 1 300px' }}><PersonLink id={p.crewMemberId} name={p.name} /> · last day {formatDate(p.lastDay)}</span>
              {p.lastDay < data.today && <span style={{ color: 'var(--text-danger)' }}>Their last day has passed: archive their profile.</span>}
              <button type="button" className="btn quiet" disabled={busy} onClick={() => saveSetting(p.crewMemberId, { lastDay: null })}>Not leaving</button>
            </div>
          ))}
        </div>
      )}

      {leftOut.length > 0 && (
        <div className="card">
          <h3 style={heading}>Left out of ground courses ({leftOut.length})</h3>
          {leftOut.map((p) => (
            <div key={p.crewMemberId} style={row}>
              <span style={{ flex: '1 1 300px' }}><PersonLink id={p.crewMemberId} name={p.name} /> · {who(p)}</span>
              <button type="button" className="btn quiet" disabled={busy} onClick={() => saveSetting(p.crewMemberId, { excluded: false })}>Put back</button>
            </div>
          ))}
        </div>
      )}

      <div className="card">
        <button type="button" className="btn" onClick={() => setShowPeople((s) => !s)} aria-expanded={showPeople}>
          {showPeople ? 'Hide people' : 'People (last day, leave out)'}
        </button>
        {showPeople && (
          <div style={{ marginTop: 8 }}>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name" aria-label="Search by name" />
            {found.map((p) => (
              <div key={p.crewMemberId} style={row}>
                <span style={{ flex: '1 1 240px' }}>
                  <PersonLink id={p.crewMemberId} name={p.name} />
                  <span style={{ ...secondary, display: 'block' }}>{who(p)}</span>
                </span>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span style={secondary}>Last day, if leaving</span>
                  <span style={{ width: 180, display: 'inline-block' }}>
                    <DateInput
                      key={p.lastDay || 'none'} defaultValue={p.lastDay || ''} disabled={busy} aria-label={`Last day for ${p.name}`}
                      onBlur={(e) => { if ((e.target.value || null) !== p.lastDay) saveSetting(p.crewMemberId, { lastDay: e.target.value || null }); }}
                    />
                  </span>
                </label>
                <button type="button" className="btn quiet" disabled={busy} onClick={() => leaveOut(p)}>Leave out</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
