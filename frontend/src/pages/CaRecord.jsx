// The cabin attendant line training record outside the flight sheets: Required
// Flights (Dash 8) and the Discussion List, plus what is still to be done.
import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { hasPendingFor } from '../lib/offline';
import { useAuth } from '../context/AuthContext';
import { formatDate } from '../lib/format';
import { TrainerPicker } from '../components/TrainerPicker';
import { AutoTextarea } from '../components/AutoTextarea';
import { DateInput } from '../components/DateInput';
import { PrintButton } from '../components/PrintButton';
import { openPrintWindow } from '../lib/print';
import { buildCaRecordHtml } from '../lib/printBuilders';

// Mirrors the server's FLIGHT_CREATOR_ROLES - who may fill in the record.
const RECORD_ROLES = [
  'HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE', 'EXAMINER',
  'TRAINING_CAPTAIN', 'CC', 'CA_TRAINER', 'CA_CHECKER', 'CA_MANAGER',
];

function useCaRecord(traineeId, refreshKey) {
  const [record, setRecord] = useState(null);
  const [error, setError] = useState(null);
  const [syncs, setSyncs] = useState(0);
  useEffect(() => {
    api.get(`/api/ca-training/trainee/${traineeId}`).then(setRecord).catch((e) => setError(e.message));
  }, [traineeId, refreshKey, syncs]);
  // Changes filled in without signal have just been sent: show the real record.
  useEffect(() => {
    const onSynced = () => setSyncs((n) => n + 1);
    window.addEventListener('loft:offline-synced', onSynced);
    return () => window.removeEventListener('loft:offline-synced', onSynced);
  }, []);
  return { record, setRecord, error, setError };
}

// Shown above the flights: flights done against the minimum, and each thing
// still standing between the trainee and Check to Line.
export function CaProgress({ traineeId, refreshKey }) {
  const { record } = useCaRecord(traineeId, refreshKey);
  if (!record) return null;
  return (
    <div className="card">
      <div style={{ fontWeight: 500, marginBottom: 6 }}>
        {record.completedFlights} of {record.minFlights} flights completed (minimum)
      </div>
      {hasPendingFor(traineeId) && (
        <div style={{ fontSize: 12, color: 'var(--text-warning)', marginBottom: 4 }}>
          Changes made without signal are still waiting to send, so this list is not up to date yet.
        </div>
      )}
      {record.missing.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-success)' }}>Everything is done. Ready for Check to Line.</div>
      ) : (
        <>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Still to do before Check to Line:</div>
          <ul style={{ fontSize: 13, margin: '4px 0 0', paddingLeft: 18 }}>
            {record.missing.map((m) => <li key={m}>{m}</li>)}
          </ul>
        </>
      )}
    </div>
  );
}

export function CaRequiredFlights({ trainee }) {
  const { user } = useAuth();
  const canEdit = RECORD_ROLES.includes(user.role) && !trainee.archived;
  const { record, setRecord, error, setError } = useCaRecord(trainee.id);
  const [adding, setAdding] = useState(null);
  const [date, setDate] = useState('');
  const [trainerId, setTrainerId] = useState(user.id);

  async function add(e, key) {
    e.preventDefault();
    setError(null);
    try {
      setRecord(await api.post(`/api/ca-training/trainee/${trainee.id}/required-flights`, { key, date, signedOffBy: trainerId || undefined }));
      setAdding(null);
      setDate('');
    } catch (err) { setError(err.message); }
  }

  async function remove(id) {
    if (!window.confirm('Remove this hand-entered flight?')) return;
    setError(null);
    try { setRecord(await api.delete(`/api/ca-training/trainee/${trainee.id}/required-flights/${id}`)); }
    catch (err) { setError(err.message); }
  }

  if (!record) return error ? <div className="error-text">{error}</div> : null;

  return (
    <div>
      {error && <div className="error-text">{error}</div>}
      <div className="card">
        <div style={{ fontWeight: 500, marginBottom: 2 }}>Required Flights</div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>
          These fill in from the flight sheets. A flight can also be added by hand.
        </div>
        {record.requiredFlights.map((r) => (
          <div key={r.key} className="row" style={{ cursor: 'default', flexDirection: 'column', alignItems: 'stretch' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 14 }}>{r.label}</div>
              <span className={`badge ${r.done ? 'pass' : 'warn'}`}>
                {r.done ? 'Done' : r.needed > 1 ? `${r.entries.length} of ${r.needed}` : 'To do'}
              </span>
            </div>
            {r.entries.map((entry) => (
              <div key={entry.id || entry.flightId} style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', gap: 8, alignItems: 'center' }}>
                <span>{formatDate(entry.date)} · {entry.byName}{entry.id ? ' · added by hand' : ''}</span>
                {entry.id && canEdit && <button type="button" onClick={() => remove(entry.id)}>Remove</button>}
              </div>
            ))}
            {canEdit && !r.done && adding !== r.key && (
              <div><button type="button" onClick={() => { setAdding(r.key); setDate(''); }} style={{ marginTop: 4 }}>Add by hand</button></div>
            )}
            {adding === r.key && (
              <form onSubmit={(e) => add(e, r.key)} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6, alignItems: 'center' }}>
                <DateInput value={date} onChange={(e) => setDate(e.target.value)} required />
                <TrainerPicker value={trainerId} fleet={trainee.fleet} onSelect={setTrainerId} />
                <button type="submit" className="primary">Save</button>
                <button type="button" onClick={() => setAdding(null)}>Cancel</button>
              </form>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const RESULTS = [
  { value: 'SATISFACTORY', label: '✓', title: 'Satisfactory' },
  { value: 'UNSATISFACTORY', label: '✗', title: 'Unsatisfactory' },
  { value: 'NA', label: 'N/A', title: 'Not applicable or not assessed' },
];

function DiscussionRow({ item, canEdit, onSave }) {
  const [comment, setComment] = useState(item.comment || '');
  const lines = (item.notes || '').split('\n').filter(Boolean);
  return (
    <div className="duty-row">
      <div className="duty-results">
        {RESULTS.map((r) => (
          <button
            key={r.value}
            type="button"
            className={`tick-btn ${item.result === r.value ? (r.value === 'UNSATISFACTORY' ? 'active-fail' : 'active-pass') : ''}`}
            disabled={!canEdit}
            aria-pressed={item.result === r.value}
            aria-label={`${r.title}: ${item.description}`}
            title={r.title}
            onClick={() => onSave({ result: item.result === r.value ? null : r.value })}
          >{r.label}</button>
        ))}
      </div>
      <div className="duty-text">
        <div style={{ fontSize: 14 }}>{item.description}</div>
        {lines.length > 0 && <ul className="duty-tasks">{lines.map((l) => <li key={l}>{l}</li>)}</ul>}
        {item.completedAt && (
          <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{item.signedOffByName} · {formatDate(item.completedAt)}</div>
        )}
      </div>
      <div className="duty-comment">
        <AutoTextarea
          disabled={!canEdit}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          onBlur={() => comment !== (item.comment || '') && onSave({ comment })}
          minHeight={36}
          placeholder={canEdit ? 'Comment' : ''}
          aria-label="Comment"
        />
      </div>
    </div>
  );
}

export function CaDiscussionList({ trainee }) {
  const { user } = useAuth();
  const canEdit = RECORD_ROLES.includes(user.role) && !trainee.archived;
  const { record, setRecord, error, setError } = useCaRecord(trainee.id);
  // Who did the discussing - the logged-in trainer unless they're entering it
  // for someone else.
  const [trainerId, setTrainerId] = useState(user.id);

  async function save(item, patch) {
    setError(null);
    const body = 'result' in patch ? { ...patch, signedOffBy: trainerId || undefined } : patch;
    try { setRecord(await api.put(`/api/ca-training/trainee/${trainee.id}/discussion/${item.id}`, body)); }
    catch (err) { setError(err.message); }
  }

  if (!record) return error ? <div className="error-text">{error}</div> : null;

  const answered = record.discussion.filter((d) => d.result).length;

  return (
    <div>
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontWeight: 500 }}>Discussion List</div>
          <PrintButton onPrint={() => openPrintWindow(`Line Training Record - ${trainee.firstName} ${trainee.lastName}`, buildCaRecordHtml(record, `${trainee.firstName} ${trainee.lastName}`))} />
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '4px 0 8px' }}>
          Tick, initial and date once the trainee has shown competency: ✓ Satisfactory, ✗ Unsatisfactory,
          N/A Not Applicable or not assessed. {answered} of {record.discussion.length} answered
          {record.unsatisfactory > 0 ? `, ${record.unsatisfactory} unsatisfactory` : ''}.
        </div>
        {canEdit && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', fontSize: 13 }}>
            Initialled by <TrainerPicker value={trainerId} fleet={trainee.fleet} onSelect={setTrainerId} />
          </div>
        )}
      </div>
      {error && <div className="error-text">{error}</div>}
      <div className="card">
        {record.discussion.map((item) => (
          <DiscussionRow key={item.id} item={item} canEdit={canEdit} onSave={(patch) => save(item, patch)} />
        ))}
        {record.discussion.length === 0 && (
          <div style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No discussion list for this fleet.</div>
        )}
      </div>
    </div>
  );
}
