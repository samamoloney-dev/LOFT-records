import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { formatDate } from '../lib/format';
import { canAmendCheckDate } from '../lib/roles';
import { DateInput } from './DateInput';

// A date box with its own Save button, so a date is only changed on purpose.
function DateAmendRow({ checkId, currentDate, onSaved, onRefused }) {
  const [value, setValue] = useState(currentDate || '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => setValue(currentDate || ''), [currentDate]);

  async function save() {
    setError(null);
    setMessage(null);
    if (!value) { setError('Enter the new date first.'); return; }
    if (value === currentDate) { setError('That is already the date on the form.'); return; }
    setBusy(true);
    try {
      const saved = await api.patch(`/api/checks/${checkId}/date`, { date: value });
      setMessage(`Date saved: ${formatDate(saved.date)}`);
      onSaved(saved);
    } catch (err) { setError(err.message); onRefused?.(); } finally { setBusy(false); }
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ width: 210 }}>
          <DateInput value={value} disabled={busy} onChange={(e) => { setValue(e.target.value); setError(null); setMessage(null); }} aria-label="New date for this form" />
        </div>
        <button type="button" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save date'}</button>
      </div>
      {error && <div className="error-text">{error}</div>}
      {message && <div style={{ fontSize: 12, color: 'var(--text-success)', marginTop: 4 }}>{message}</div>}
    </div>
  );
}

// On the form itself: who changed the date (if anyone has) and, for the roles
// above while the form is still open, the control to change it. setChecks is
// the screen's own list, so the form shows the new date straight away.
export function CheckDateAmend({ check, setChecks }) {
  const { user } = useAuth();
  if (!check) return null;
  const amended = check.details?.dateAmended;
  // Not once the form has been submitted, only the record of any earlier change.
  const canChange = canAmendCheckDate(user) && !check.completedAt && !check.result && !check.archived;
  if (!canChange && !amended) return null;

  return (
    <div className="card">
      {canChange && (
        <>
          <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 6 }}>Amend the form date</div>
          <DateAmendRow
            checkId={check.id}
            currentDate={check.details?.date || ''}
            onSaved={({ id, date, dateAmended }) => setChecks((cs) => cs.map((c) => (c.id === id ? { ...c, details: { ...c.details, date, dateAmended } } : c)))}
          />
        </>
      )}
      {amended && (
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: canChange ? 8 : 0 }}>
          Date changed {amended.from ? `from ${formatDate(amended.from)} ` : ''}to {formatDate(amended.to)} by {amended.byName} on {formatDate(amended.at)}.
        </div>
      )}
    </div>
  );
}

// Every form still open, with just its date to amend - how these roles reach a
// form they cannot open themselves (Flight Ops Admin and most check types).
export function OpenCheckDates({ onChanged }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState(null);

  const load = () => api.get('/api/checks/open-dates').then(setRows).catch((e) => setError(e.message));

  useEffect(() => {
    if (!open) return undefined;
    setRows(null);
    setError(null);
    load();
    // A form submitted further down the page leaves the list straight away.
    window.addEventListener('loft:check-submitted', load);
    return () => window.removeEventListener('loft:check-submitted', load);
  }, [open]);

  const needle = search.trim().toLowerCase();
  const shown = (rows || []).filter((r) => !needle || `${r.name} ${r.label} ${r.assessor}`.toLowerCase().includes(needle));

  return (
    <div className={open ? 'card amend-dates' : 'amend-dates'} style={{ marginBottom: open ? '1rem' : '0.5rem', textAlign: open ? undefined : 'right' }}>
      <button type="button" className="btn quiet" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? 'Hide open form dates' : 'Amend the date on an open form'}
      </button>
      {open && (
        <div style={{ marginTop: 10 }}>
          {error && <div className="error-text">{error}</div>}
          {!rows && !error && <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Loading…</div>}
          {rows && (
            <>
              <input type="search" placeholder="Search by name, check or assessor" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search open forms" />
              {shown.length === 0 && <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 8 }}>No open forms found.</div>}
              {shown.map((r) => (
                <div key={r.id} style={{ borderTop: '0.5px solid var(--border)', padding: '10px 0' }}>
                  <div style={{ fontSize: 14, fontWeight: 500 }}>{r.name} · {r.label}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    {r.date ? `Form date ${formatDate(r.date)}` : 'No date'}{r.assessor ? ` · Assessor: ${r.assessor}` : ''}
                  </div>
                  <DateAmendRow
                    checkId={r.id}
                    currentDate={r.date}
                    onSaved={({ id, date }) => { setRows((all) => all.map((x) => (x.id === id ? { ...x, date } : x))); onChanged?.(); }}
                    // Perhaps submitted by someone else since the list was read.
                    onRefused={load}
                  />
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
