import { useState } from 'react';
import { api } from '../api/client';
import { DateInput } from './DateInput';
import { formatDate } from '../lib/format';

const HF_NAME = /^human factors\s*-\s*[123]$/i;

export const isHumanFactors = (row) => !!row?.competencyTypeId && HF_NAME.test(String(row.name || '').trim());

// Shown before a Human Factors completion is saved: the three expiry dates that
// follow from it (see backend lib/humanFactors.js), which can be changed with a
// reason. `plan` comes from GET /api/crew/:id/human-factors.
export function HumanFactorsConfirm({ crewMemberId, row, plan, onSaved, onDateOnly, onCancel }) {
  const [dates, setDates] = useState(() => Object.fromEntries(plan.rows.map((r) => [r.competencyTypeId, r.newDue])));
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const changed = plan.rows.some((r) => dates[r.competencyTypeId] !== r.newDue);
  const ready = plan.rows.every((r) => dates[r.competencyTypeId])
    && (!changed || reason.trim())
    && (!plan.outOfOrder || checked);
  // Fixing the date of a course already on file, rather than recording a new one.
  const dateOnlyOffered = plan.correction || !!plan.newerOnFile;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/crew/${crewMemberId}/human-factors`, {
        competencyTypeId: row.competencyTypeId,
        completedDate: plan.completedDate,
        dueDates: dates,
        reason: changed ? reason.trim() : undefined,
        checkedOutOfOrder: checked,
      });
      onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog" aria-modal="true" aria-labelledby="hf-confirm-title"
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }}
    >
      <div className="card" style={{ width: '100%', maxWidth: 460, maxHeight: '90vh', overflowY: 'auto', margin: 0, background: 'var(--surface-1)' }}>
        <div id="hf-confirm-title" style={{ fontWeight: 600, marginBottom: 4 }}>Check the new due dates</div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
          {plan.module} completed {formatDate(plan.completedDate)}.
        </div>

        {plan.outOfOrder && (
          <div className="error-text" style={{ marginBottom: 10 }}>
            {plan.outOfOrder.name} is the one due ({formatDate(plan.outOfOrder.due)}), not {plan.module}. Check which module was done before saving.
            Saving moves all three dates from this one.
          </div>
        )}
        {plan.newerOnFile && (
          <div style={{ fontSize: 13, marginBottom: 10 }}>
            A newer course is on file ({plan.newerOnFile.name}, {formatDate(plan.newerOnFile.date)}), so the due dates follow that one.
          </div>
        )}

        {plan.rows.map((r) => (
          <div className="field" key={r.competencyTypeId}>
            <label>{r.name} due <span style={{ textTransform: 'none' }}>(now {r.currentDue ? formatDate(r.currentDue) : 'not set'})</span></label>
            <DateInput
              disabled={busy}
              value={dates[r.competencyTypeId]}
              onChange={(e) => setDates((d) => ({ ...d, [r.competencyTypeId]: e.target.value }))}
            />
          </div>
        ))}

        {changed && (
          <div className="field">
            <label>Reason for changing a calculated date</label>
            <input value={reason} maxLength={500} disabled={busy} onChange={(e) => setReason(e.target.value)} />
          </div>
        )}
        {plan.outOfOrder && (
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginBottom: 10, textTransform: 'none' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            I have checked: it was {plan.module}
          </label>
        )}

        {error && <div className="error-text">{error}</div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <button type="button" className="primary" disabled={busy || !ready} style={{ opacity: busy || !ready ? 0.5 : 1 }} onClick={save}>{busy ? 'Saving…' : 'Confirm and save'}</button>
          {dateOnlyOffered && (
            <button type="button" disabled={busy} onClick={onDateOnly}>Save completed date only</button>
          )}
          <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
