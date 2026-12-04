import { useState } from 'react';
import { api } from '../api/client';
import { DateInput } from './DateInput';
import { formatDate } from '../lib/format';

// Shown before a course completion is saved: the expiry that follows from it
// (see backend routes/courseExpiry.js), which can be changed with a reason.
// `calculation` comes from GET /api/crew/:id/competencies/:typeId/expiry.
export function CourseExpiryConfirm({ crewMemberId, row, calculation, onSaved, onDateOnly, onCancel }) {
  const [due, setDue] = useState(calculation.newDue);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const changed = due !== calculation.newDue;
  const ready = !!due && (!changed || !!reason.trim());
  // For fixing a completion date while leaving the expiry on file alone.
  const keepOffered = !!calculation.currentDue && calculation.currentDue !== calculation.newDue;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/crew/${crewMemberId}/competencies/${row.competencyTypeId}/completion`, {
        completedDate: calculation.completedDate,
        dueDate: due,
        reason: changed ? reason.trim() : undefined,
      });
      onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog" aria-modal="true" aria-labelledby="expiry-confirm-title"
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }}
    >
      <div className="card" style={{ width: '100%', maxWidth: 460, maxHeight: '90vh', overflowY: 'auto', margin: 0, background: 'var(--surface-1)' }}>
        <div id="expiry-confirm-title" style={{ fontWeight: 600, marginBottom: 4 }}>Check the new due date</div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
          {calculation.name} completed {formatDate(calculation.completedDate)}. {calculation.basis}
        </div>

        <div className="field">
          <label>Due <span style={{ textTransform: 'none' }}>(now {calculation.currentDue ? formatDate(calculation.currentDue) : 'not set'})</span></label>
          <DateInput disabled={busy} value={due} onChange={(e) => setDue(e.target.value)} />
        </div>
        {changed && (
          <div className="field">
            <label>Reason for changing a calculated date</label>
            <input value={reason} maxLength={500} disabled={busy} onChange={(e) => setReason(e.target.value)} />
          </div>
        )}

        {error && <div className="error-text">{error}</div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <button type="button" className="primary" disabled={busy || !ready} style={{ opacity: busy || !ready ? 0.5 : 1 }} onClick={save}>{busy ? 'Saving…' : 'Confirm and save'}</button>
          {keepOffered && (
            <button type="button" disabled={busy} onClick={onDateOnly}>Keep due {formatDate(calculation.currentDue)}</button>
          )}
          <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
