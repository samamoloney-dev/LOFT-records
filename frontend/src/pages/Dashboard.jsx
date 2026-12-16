import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatUserRole, formatFleet } from '../lib/format';
import { CompletedChecksAlert } from '../components/CompletedChecksAlert';

const CARD_STYLES = {
  red: { background: '#fbe1e1', color: '#8f1d1d' },
  amber: { background: '#fdf2d0', color: '#8a6100' },
  gray: { background: '#e5e7eb', color: '#4b5563' },
  blue: { background: '#e0e7ff', color: '#3730a3' },
  green: { background: '#dff5e1', color: '#14632f' },
};

// A count of 0 is good news, not an alarm - a red/amber "0 Overdue" card
// would read as if something's wrong, so zero always falls back to the
// neutral gray palette regardless of the card's usual color.
function SummaryCard({ label, value, color, onClick }) {
  const style = value === 0 ? CARD_STYLES.gray : CARD_STYLES[color];
  return (
    <div
      className="card"
      onClick={onClick}
      style={{ ...style, flex: '1 1 140px', textAlign: 'center', cursor: 'pointer' }}
    >
      <div style={{ fontSize: 26, fontWeight: 600 }}>{value}</div>
      <div style={{ fontSize: 12, marginTop: 2 }}>{label}</div>
    </div>
  );
}

// Same red/amber/gray palette as the Overdue/Due Soon/Not Yet Completed
// summary cards above (CARD_STYLES) - a row's colour here should match
// whichever of those cards it's counted under, rather than reading as one
// flat undifferentiated list. Rows with no due-date status (a Clearance
// Form or Upgrade Record ready-to-archive nudge) stay plain.
const ATTENTION_ROW_STYLES = {
  overdue: CARD_STYLES.red,
  due_soon: CARD_STYLES.amber,
  not_completed: CARD_STYLES.gray,
};

function NeedsAttentionPanel({ data, total, navigate }) {
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '0.5rem' }}>
        <h3 style={{ margin: 0 }}>Needs Attention</h3>
        {total > data.length && (
          <span
            style={{ fontSize: 12, color: 'var(--text-accent)', cursor: 'pointer' }}
            onClick={() => navigate('/currency?filter=overdue')}
          >View all ({total})</span>
        )}
      </div>
      {data.length === 0 && (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>Nothing needs attention right now.</div>
      )}
      {data.map((row) => (
        <div key={row.key} className="card row" onClick={() => navigate(row.linkTo)} style={ATTENTION_ROW_STYLES[row.status]}>
          <div style={{ fontSize: 13 }}>{row.text}</div>
        </div>
      ))}
    </div>
  );
}

// Everything due in the next 45 days (see backend dashboard.js comingUp), not
// only what someone has planned - with what has been done about it.
const COMING_UP_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'checks', label: 'Checks' },
  { key: 'courses', label: 'Courses & competencies' },
  { key: 'open', label: 'Not yet rostered' },
];

function Badge({ style, children }) {
  return <span className="badge" style={{ fontSize: 11, ...style }}>{children}</span>;
}

// Box colour: how urgent it is (red = overdue or due within 10 days, amber =
// 11-30 days, yellow = 31-45 days) until something has been done about it -
// then blue once the check form is issued, green once rostered. Rows stay in
// date order either way.
const YELLOW = { background: '#fcf7c8', color: '#6b5d00' };
const TEAL = { background: '#d6f1ec', color: '#0f5b52' };
function comingUpStyle(row) {
  if (row.refresherDone) return TEAL;
  if (row.issued) return CARD_STYLES.blue;
  if (row.rostered) return CARD_STYLES.green;
  if (row.status === 'overdue' || row.status === 'important') return CARD_STYLES.red;
  if (row.status === 'due_soon') return CARD_STYLES.amber;
  return YELLOW;
}

function dueText(row) {
  if (row.daysLeft === null || row.daysLeft === undefined) return `Booked ${formatDate(row.date)}`;
  return `${row.daysLeft < 0 ? 'Was due' : 'Due'} ${formatDate(row.dueDate)}`;
}

// The days-to-go pill: solid colour by urgency (red / amber / yellow), so it
// stands out whatever colour the box has turned.
const DAYS_PILL = {
  red: { background: '#c62828', color: '#fff' },
  amber: { background: '#e08a00', color: '#fff' },
  yellow: { background: '#e6c200', color: '#3d3300' },
};
function daysPill(row) {
  if (row.daysLeft === null || row.daysLeft === undefined) return null;
  const n = Math.abs(row.daysLeft);
  const unit = n === 1 ? 'day' : 'days';
  if (row.daysLeft < 0) return { text: `${n} ${unit} overdue`, style: DAYS_PILL.red };
  const style = row.daysLeft <= 10 ? DAYS_PILL.red : row.daysLeft <= 30 ? DAYS_PILL.amber : DAYS_PILL.yellow;
  return { text: row.daysLeft === 0 ? 'Due today' : `${n} ${unit} to go`, style };
}

function ComingUpPanel({ data, navigate }) {
  const [filter, setFilter] = useState('all');
  const shown = data.filter((row) => (
    filter === 'all'
    || (filter === 'checks' && row.isCheck)
    || (filter === 'courses' && !row.isCheck)
    || (filter === 'open' && row.isCheck && !row.rostered && !row.issued)
  ));
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '0.25rem' }}>
        <h3 style={{ margin: 0 }}>Coming Up <span style={{ fontWeight: 400, fontSize: 13, color: 'var(--text-secondary)' }}>· next 45 days ({data.length})</span></h3>
        <span
          style={{ fontSize: 12, color: 'var(--text-accent)', cursor: 'pointer' }}
          onClick={() => navigate('/planning')}
        >View full planning calendar</span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 11, margin: '0 0 0.4rem', color: 'var(--text-secondary)' }}>
        {[['Overdue / within 10 days', CARD_STYLES.red], ['11-30 days', CARD_STYLES.amber], ['31-45 days', YELLOW], ['Rostered', CARD_STYLES.green], ['Check form issued', CARD_STYLES.blue], ['Completed', TEAL]].map(([text, style]) => (
          <span key={text}><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, marginRight: 4, border: '0.5px solid #0003', background: style.background }} />{text}</span>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '0 0 0.5rem' }}>
        {COMING_UP_FILTERS.map((f) => (
          <button key={f.key} type="button" className={filter === f.key ? 'primary' : ''} style={{ fontSize: 12, padding: '3px 10px' }} onClick={() => setFilter(f.key)}>{f.label}</button>
        ))}
      </div>
      {shown.length === 0 && (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>
          {data.length === 0 ? 'Nothing is due in the next 45 days.' : 'Nothing in this list.'}
        </div>
      )}
      <div style={{ maxHeight: 560, overflowY: 'auto' }}>
        {shown.map((row) => (
          <div key={row.key} className="card row" onClick={() => navigate(row.linkTo)} style={comingUpStyle(row)}>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 500 }}>{row.label} · {row.crewMemberName}</div>
              <div style={{ fontSize: 12 }}>
                {dueText(row)} · {row.fleets.map(formatFleet).join(', ')}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
              {daysPill(row) && <Badge style={{ ...daysPill(row).style, fontSize: 13, fontWeight: 700, padding: '3px 12px' }}>{daysPill(row).text}</Badge>}
              {row.refresherDone && <Badge style={{ background: '#fff8', color: 'inherit' }}>Completed - follows the line check</Badge>}
              {row.issued && <Badge style={{ background: '#fff8', color: 'inherit' }}>Check form issued</Badge>}
              {row.rostered && <Badge style={{ background: '#fff8', color: 'inherit' }}>Rostered</Badge>}
              {!row.issued && !row.rostered && row.plannedDate && <Badge style={{ background: '#fff8', color: 'inherit' }}>Planned {formatDate(row.plannedDate)}</Badge>}
              {row.isCheck && !row.issued && !row.rostered && !row.plannedDate && <Badge style={{ background: '#fff8', color: 'inherit' }}>Not yet rostered</Badge>}
              {(row.issued || row.rostered || row.plannedDate) && (row.assignedToName || row.formDate) && (
                <div style={{ fontSize: 12 }}>
                  {[row.assignedToName, row.issued && row.formDate ? formatDate(row.formDate) : null].filter(Boolean).join(' · ')}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const BAR_COLOR = (percent) => (percent >= 80 ? '#2f9e44' : percent >= 50 ? '#e8a33d' : '#d9433a');

function FleetSnapshotPanel({ data, navigate }) {
  return (
    <div>
      <h3 style={{ margin: '0 0 0.5rem' }}>Fleet Currency Snapshot</h3>
      {data.map((f) => (
        <div key={f.fleet} className="card" style={{ cursor: 'pointer' }} onClick={() => navigate(`/currency?fleet=${f.fleet}`)}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
            <span style={{ fontWeight: 500 }}>{formatFleet(f.fleet)}</span>
            <span style={{ color: 'var(--text-secondary)' }}>
              {f.total ? `${f.current}/${f.total} current (${f.percent}%)` : 'No crew tracked'}
            </span>
          </div>
          {f.total > 0 && (
            <div style={{ height: 6, borderRadius: 3, background: 'var(--border)', overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${f.percent}%`, background: BAR_COLOR(f.percent) }} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// Onboarding LOFT trainees and candidates partway through an Upgrade
// Record are both "in training" - unified into one list (see
// backend/src/routes/dashboard.js traineeProgress) instead of the
// onboarding-only list this used to be.
function TraineeProgressPanel({ data, navigate }) {
  return (
    <div>
      <h3 style={{ margin: '0 0 0.5rem' }}>In Training</h3>
      {data.length === 0 && (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>Nobody currently in training.</div>
      )}
      {data.map((t) => (
        <div key={t.id} className="card row" onClick={() => navigate(t.linkTo)}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 500 }}>{t.name}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {formatFleet(t.fleet)} · {t.isUpgrade
                ? `${t.variantLabel} — in progress`
                : t.type === 'PILOT'
                  ? `Phase ${t.phase} · ${t.groundSchoolTotal ? `${t.groundSchoolComplete}/${t.groundSchoolTotal} ground school` : 'No ground school items'}`
                  : `${t.flightCount} flight${t.flightCount === 1 ? '' : 's'} · ${t.loftTotal ? `${t.loftComplete}/${t.loftTotal} LOFT sign-offs` : 'No sign-off items'}`}
            </div>
          </div>
          {t.stalled && (
            <span className="badge warn" style={{ fontSize: 11 }}>
              No activity {t.lastActivity ? `since ${formatDate(t.lastActivity)}` : 'yet'}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function timeAgo(iso) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function RecentActivityPanel({ data, navigate }) {
  return (
    <div>
      <h3 style={{ margin: '0 0 0.5rem' }}>Recent Activity</h3>
      {data.length === 0 && (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>Nothing has happened yet.</div>
      )}
      {data.map((a) => (
        <div
          key={a.id}
          className="card row"
          style={{ cursor: a.linkTo ? 'pointer' : 'default' }}
          onClick={() => a.linkTo && navigate(a.linkTo)}
        >
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13 }}>{a.description}</div>
            <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{a.actorName}</div>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)' }} title={formatDate(a.timestamp)}>{timeAgo(a.timestamp)}</div>
        </div>
      ))}
    </div>
  );
}

export function Dashboard() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const navigate = useNavigate();

  useEffect(() => {
    api.get('/api/dashboard/summary').then(setData).catch((e) => setError(e.message));
  }, []);

  if (error) return <div className="error-text">{error}</div>;
  if (!data) return <div className="page-loading">Loading…</div>;

  const { summary } = data;

  return (
    <div>
      <CompletedChecksAlert />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <div style={{ fontSize: 18, fontWeight: 600 }}>Welcome back, {user.name}</div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{formatUserRole(user.role)} · {formatDate(new Date().toISOString())}</div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => navigate('/checks')}>Add Check</button>
          <button onClick={() => navigate('/planning')}>Go to Planning</button>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: '1.5rem' }}>
        <SummaryCard label="Overdue" value={summary.overdue} color="red" onClick={() => navigate('/currency?filter=overdue')} />
        {/* summary.dueSoon combines all three graduated advance-warning bands
            (important/due_soon/approaching - see dashboard.js), so it can't
            deep-link to a single Currency Overview status tab the way the
            other cards do - opens unfiltered instead. */}
        <SummaryCard label="Due Soon" value={summary.dueSoon} color="amber" onClick={() => navigate('/currency')} />
        <SummaryCard label="Not Yet Completed" value={summary.notCompleted} color="gray" onClick={() => navigate('/currency?filter=not_completed')} />
        <SummaryCard label="Not Yet Rostered" value={summary.notYetRostered} color="gray" onClick={() => navigate('/currency?rostered=not_rostered')} />
        <SummaryCard label="In Training" value={summary.inTraining} color="blue" onClick={() => navigate('/trainees')} />
        <SummaryCard label="Checks In Progress" value={summary.inTrainingChecks} color="blue" onClick={() => navigate('/checks')} />
        <SummaryCard label="Crew Current" value={`${summary.crewCurrentPercent}%`} color="green" onClick={() => navigate('/currency?filter=ok')} />
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.5rem' }}>
        <div style={{ flex: '1 1 420px', minWidth: 320 }}>
          <NeedsAttentionPanel data={data.needsAttention} total={data.needsAttentionTotal} navigate={navigate} />
          <div style={{ marginTop: '1.5rem' }}>
            <ComingUpPanel data={data.comingUp} navigate={navigate} />
          </div>
        </div>
        <div style={{ flex: '1 1 420px', minWidth: 320 }}>
          <TraineeProgressPanel data={data.traineeProgress} navigate={navigate} />
          <div style={{ marginTop: '1.5rem' }}>
            <FleetSnapshotPanel data={data.fleetSnapshot} navigate={navigate} />
          </div>
        </div>
      </div>

      <div style={{ marginTop: '1.5rem' }}>
        <RecentActivityPanel data={data.recentActivity} navigate={navigate} />
      </div>
    </div>
  );
}
