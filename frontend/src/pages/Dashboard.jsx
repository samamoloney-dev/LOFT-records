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
    <button type="button" className="stat-tile" onClick={onClick} style={style}>
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </button>
  );
}

// A titled white box holding a list of rows.
function Panel({ title, note, action, onAction, children }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h3>{title}{note && <span className="panel-note"> · {note}</span>}</h3>
        {action && <button type="button" className="link-button" onClick={onAction}>{action}</button>}
      </div>
      {children}
    </section>
  );
}

// The first few rows, with the rest behind a button.
function ShortList({ items, limit, render }) {
  const [all, setAll] = useState(false);
  return (
    <>
      {(all ? items : items.slice(0, limit)).map(render)}
      {items.length > limit && (
        <button type="button" className="panel-more" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </>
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
    <Panel
      title="Needs Attention"
      action={total > data.length ? `View all (${total})` : null}
      onAction={() => navigate('/currency?filter=overdue')}
    >
      {data.length === 0 && <div className="panel-empty">Nothing needs attention right now.</div>}
      {data.map((row) => {
        // Sent as "Name — item — how late — what is missing".
        const [name, item, ...rest] = row.text.split(' — ');
        const style = ATTENTION_ROW_STYLES[row.status];
        const pill = style ? rest.shift() : null;
        return (
          <div key={row.key} className="list-row" onClick={() => navigate(row.linkTo)}>
            <span className="list-mark" style={{ background: style ? style.color : 'var(--border-strong)' }} />
            <div className="list-main">
              <div className="list-title">{name}</div>
              <div className="list-sub">{[item, ...rest].join(' · ')}</div>
            </div>
            {pill && <span className="pill" style={style}>{pill}</span>}
          </div>
        );
      })}
    </Panel>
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

// What has been done about an item, in a line under its days pill.
function stateText(row) {
  const who = [row.assignedToName, row.issued && row.formDate ? formatDate(row.formDate) : null];
  if (row.refresherDone) return 'Completed - follows the line check';
  if (row.issued) return ['Check form issued', ...who].filter(Boolean).join(' · ');
  if (row.rostered) return ['Rostered', ...who].filter(Boolean).join(' · ');
  if (row.plannedDate) return [`Planned ${formatDate(row.plannedDate)}`, row.assignedToName].filter(Boolean).join(' · ');
  return row.isCheck ? 'Not yet rostered' : '';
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
    <Panel title="Coming Up" note={`next 45 days (${data.length})`} action="Planning calendar" onAction={() => navigate('/planning')}>
      <div className="panel-tools">
        <div className="filter-row">
          {COMING_UP_FILTERS.map((f) => (
            <button key={f.key} type="button" className={filter === f.key ? 'active' : ''} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</button>
          ))}
        </div>
        <div className="legend">
          {[['Overdue / 10 days', CARD_STYLES.red], ['11-30 days', CARD_STYLES.amber], ['31-45 days', YELLOW], ['Rostered', CARD_STYLES.green], ['Form issued', CARD_STYLES.blue], ['Completed', TEAL]].map(([text, style]) => (
            <span key={text}><i style={{ background: style.background }} />{text}</span>
          ))}
        </div>
      </div>
      {shown.length === 0 && (
        <div className="panel-empty">{data.length === 0 ? 'Nothing is due in the next 45 days.' : 'Nothing in this list.'}</div>
      )}
      <div className="tint-list">
        {shown.map((row) => {
          const pill = daysPill(row);
          const state = stateText(row);
          return (
            <div key={row.key} className="tint-row" onClick={() => navigate(row.linkTo)} style={comingUpStyle(row)}>
              <div className="list-main">
                <div className="list-title">{row.crewMemberName}</div>
                <div className="list-sub">{row.label}</div>
                <div className="list-sub">{dueText(row)} · {row.fleets.map(formatFleet).join(', ')}</div>
              </div>
              <div className="tint-side">
                {pill && <span className="pill" style={pill.style}>{pill.text}</span>}
                {state && <span className="list-sub">{state}</span>}
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

const BAR_COLOR = (percent) => (percent >= 80 ? '#2f9e44' : percent >= 50 ? '#e8a33d' : '#d9433a');

function FleetSnapshotPanel({ data, navigate }) {
  return (
    <Panel title="Fleet Currency">
      {data.map((f) => (
        <div key={f.fleet} className="list-row" onClick={() => navigate(`/currency?fleet=${f.fleet}`)}>
          <div className="list-main">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 5 }}>
              <span className="list-title">{formatFleet(f.fleet)}</span>
              <span className="list-sub">{f.total ? `${f.current}/${f.total} current (${f.percent}%)` : 'No crew tracked'}</span>
            </div>
            {f.total > 0 && (
              <div style={{ height: 6, borderRadius: 3, background: 'var(--border)', overflow: 'hidden' }}>
                <div style={{ height: '100%', width: `${f.percent}%`, background: BAR_COLOR(f.percent) }} />
              </div>
            )}
          </div>
        </div>
      ))}
    </Panel>
  );
}

// Onboarding LOFT trainees and candidates partway through an Upgrade
// Record are both "in training" - unified into one list (see
// backend/src/routes/dashboard.js traineeProgress) instead of the
// onboarding-only list this used to be.
function TraineeProgressPanel({ data, navigate }) {
  return (
    <Panel title="In Training" note={data.length ? String(data.length) : null}>
      {data.length === 0 && <div className="panel-empty">Nobody currently in training.</div>}
      <ShortList
        items={data}
        limit={8}
        render={(t) => (
          <div key={t.id} className="list-row" onClick={() => navigate(t.linkTo)}>
            <div className="list-main">
              <div className="list-title">{t.name}</div>
              <div className="list-sub">
                {formatFleet(t.fleet)} · {t.isUpgrade
                  ? `${t.variantLabel} — in progress`
                  : t.type === 'PILOT'
                    ? `Phase ${t.phase} · ${t.groundSchoolTotal ? `${t.groundSchoolComplete}/${t.groundSchoolTotal} ground school` : 'No ground school items'}`
                    : `${t.flightCount} flight${t.flightCount === 1 ? '' : 's'} · ${t.loftTotal ? `${t.loftComplete}/${t.loftTotal} LOFT sign-offs` : 'No sign-off items'}`}
              </div>
            </div>
            {t.stalled && (
              <span className="badge warn">No activity {t.lastActivity ? `since ${formatDate(t.lastActivity)}` : 'yet'}</span>
            )}
          </div>
        )}
      />
    </Panel>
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
    <Panel title="Recent Activity">
      {data.length === 0 && <div className="panel-empty">Nothing has happened yet.</div>}
      <ShortList
        items={data}
        limit={6}
        render={(a) => (
          <div key={a.id} className="list-row" style={{ cursor: a.linkTo ? 'pointer' : 'default' }} onClick={() => a.linkTo && navigate(a.linkTo)}>
            <div className="list-main">
              <div style={{ fontSize: 13 }}>{a.description}</div>
              <div className="list-sub">{a.actorName}</div>
            </div>
            <div className="list-sub" title={formatDate(a.timestamp)}>{timeAgo(a.timestamp)}</div>
          </div>
        )}
      />
    </Panel>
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
          <button className="btn primary" onClick={() => navigate('/checks')}>Add Check</button>
          <button className="btn" onClick={() => navigate('/planning')}>Go to Planning</button>
        </div>
      </div>

      <div className="stat-grid">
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

      <div className="home-columns">
        <div>
          <NeedsAttentionPanel data={data.needsAttention} total={data.needsAttentionTotal} navigate={navigate} />
          <ComingUpPanel data={data.comingUp} navigate={navigate} />
        </div>
        <div>
          <TraineeProgressPanel data={data.traineeProgress} navigate={navigate} />
          <FleetSnapshotPanel data={data.fleetSnapshot} navigate={navigate} />
        </div>
      </div>

      <RecentActivityPanel data={data.recentActivity} navigate={navigate} />
    </div>
  );
}
