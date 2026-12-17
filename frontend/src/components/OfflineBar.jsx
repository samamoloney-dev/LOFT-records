import { useEffect, useState } from 'react';
import { useOfflineState, flush, dismissFailed } from '../lib/offline';
import { prepareOffline } from '../lib/offlinePrepare';

// Saved-at time, in Perth time like the rest of the app.
const formatTime = (ms) => new Date(ms).toLocaleString('en-AU', { timeZone: 'Australia/Perth', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// Shown at the top of every page while there is something to know: no signal,
// changes waiting to be sent, or changes the server turned down.
export function OfflineBar() {
  const { online, pending, failed, sending } = useOfflineState();
  if (online && !pending.length && !failed.length) return null;
  return (
    <>
      {!online && (
        <div className="card" style={{ background: 'var(--bg-warning)', color: 'var(--text-warning)', fontSize: 13 }}>
          <strong>You're offline.</strong> Cabin attendant records you saved on this phone still open, and
          anything you tick or write is kept here and sent by itself when you're back in signal.
          {pending.length > 0 && <> <strong>{pending.length} change{pending.length === 1 ? '' : 's'} waiting to send.</strong></>}
          {' '}Signing, completing a flight and adding a flight need signal.
        </div>
      )}
      {online && pending.length > 0 && (
        <div className="card" style={{ background: 'var(--bg-accent)', fontSize: 13, display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
          <span>{sending ? 'Sending' : 'Waiting to send'} {pending.length} saved change{pending.length === 1 ? '' : 's'}.</span>
          <button type="button" disabled={sending} onClick={flush}>Send now</button>
        </div>
      )}
      {failed.length > 0 && (
        <div className="card" style={{ background: 'var(--bg-danger)', color: 'var(--text-danger)', fontSize: 13 }}>
          <strong>{failed.length} change{failed.length === 1 ? '' : 's'} filled in without signal could not be saved:</strong>
          {failed.map((f) => (
            <div key={f.id} style={{ display: 'flex', gap: 8, justifyContent: 'space-between', alignItems: 'center', borderTop: '0.5px solid rgba(179, 38, 30, 0.2)', marginTop: 6, paddingTop: 6 }}>
              <span>{f.label}. {f.reason}. Fill it in again if it still matters.</span>
              <button type="button" onClick={() => dismissFailed(f.id)}>Dismiss</button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// On the trainee list: what is saved on this phone for offline use, and a way
// to refresh it before a flight.
export function OfflineReady() {
  const { online, prepared } = useOfflineState();
  const [busy, setBusy] = useState(false);
  const [failedOnce, setFailedOnce] = useState(false);
  async function refresh() {
    setBusy(true);
    setFailedOnce(!(await prepareOffline()));
    setBusy(false);
  }
  useEffect(() => { setFailedOnce(false); }, [prepared?.at]);
  return (
    <div className="card" style={{ fontSize: 13, display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <div>
        <strong>Offline use</strong>
        <div style={{ color: 'var(--text-secondary)' }}>
          {prepared
            ? `${prepared.count} cabin attendant record${prepared.count === 1 ? '' : 's'} saved on this phone at ${formatTime(prepared.at)}. Add each flight before take-off; ticks and comments can then be done without signal.`
            : 'Open this page with signal before a flight so the records are saved on this phone.'}
          {failedOnce && <span style={{ color: 'var(--text-danger)' }}> Some records could not be saved. Try again.</span>}
        </div>
      </div>
      <button type="button" disabled={busy || !online} onClick={refresh}>{busy ? 'Saving...' : 'Save again now'}</button>
    </div>
  );
}
