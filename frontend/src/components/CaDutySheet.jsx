import { useState } from 'react';
import { api } from '../api/client';
import { useOptimisticSave } from '../lib/optimisticSave';
import { caSheetFor, DASH8_REQUIRED_ON_FLIGHT } from '../lib/caSheets';
import { AutoTextarea } from './AutoTextarea';

function CommentBox({ initial, disabled, onSave }) {
  const [value, setValue] = useState(initial || '');
  return (
    <AutoTextarea
      disabled={disabled}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => value !== (initial || '') && onSave(value)}
      minHeight={36}
      placeholder={disabled ? '' : 'Comment'}
      aria-label="Comment"
    />
  );
}

// One flight's duty sheet: a tick and a comment for each heading, and on the
// Dash 8 the required flights this one covered.
export function CaDutySheet({ flight, fleet, canEdit, onChange }) {
  const [error, setError] = useState(null);
  const optimisticSave = useOptimisticSave();
  const stored = flight.caSheet || {};
  const sheet = { ticks: {}, comments: {}, required: {}, ...stored };
  const layout = caSheetFor(fleet, { loftNo: sheet.loftNo, aircraft: flight.sectorDetails?.aircraft });

  function save(group, key, value) {
    setError(null);
    optimisticSave({
      apply: () => {
        const next = { ...sheet[group] };
        if (value) next[key] = value; else delete next[key];
        onChange({ ...flight, caSheet: { ...sheet, [group]: next } });
      },
      send: () => api.put(`/api/ca-training/flight/${flight.id}`, { [group]: { [key]: value } }),
      onServer: onChange,
      onError: (err) => {
        setError(err.message);
        api.get(`/api/flights/${flight.id}`).then(onChange).catch(() => {});
      },
    });
  }

  const ticked = layout.rows.filter((r) => sheet.ticks[r.key]).length;

  return (
    <div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 8 }}>
        {layout.title} sheet · {ticked} of {layout.rows.length} ticked. Tick what was completed on this flight.
      </div>
      {error && <div className="error-text">{error}</div>}
      <div className="card">
        {layout.rows.map((row) => (
          <div key={row.key} className="duty-row">
            <button
              type="button"
              className={`tick-btn ${sheet.ticks[row.key] ? 'active-pass' : ''}`}
              disabled={!canEdit}
              aria-pressed={!!sheet.ticks[row.key]}
              aria-label={row.label}
              onClick={() => save('ticks', row.key, !sheet.ticks[row.key])}
            >{sheet.ticks[row.key] ? '✓' : ''}</button>
            <div className="duty-text">
              <div style={{ fontSize: 14, fontWeight: 500 }}>{row.label}</div>
              {row.tasks.length > 0 && <ul className="duty-tasks">{row.tasks.map((t) => <li key={t}>{t}</li>)}</ul>}
            </div>
            <div className="duty-comment">
              <CommentBox initial={sheet.comments[row.key]} disabled={!canEdit} onSave={(v) => save('comments', row.key, v)} />
            </div>
          </div>
        ))}
      </div>
      {fleet === 'CA_DASH_8' && (
        <div className="card">
          <div style={{ fontWeight: 500, marginBottom: 2 }}>Required flights covered on this flight</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
            The two Dash 8-100 flights count themselves.
          </div>
          {DASH8_REQUIRED_ON_FLIGHT.map(([key, label]) => (
            <div key={key} className="row" style={{ cursor: 'default' }}>
              <button
                type="button"
                className={`tick-btn ${sheet.required[key] ? 'active-pass' : ''}`}
                disabled={!canEdit}
                aria-pressed={!!sheet.required[key]}
                aria-label={label}
                onClick={() => save('required', key, !sheet.required[key])}
              >{sheet.required[key] ? '✓' : ''}</button>
              <div style={{ flex: 1, fontSize: 13 }}>{label}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
