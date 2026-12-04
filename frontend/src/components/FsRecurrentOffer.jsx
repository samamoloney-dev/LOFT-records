import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { formatDate } from '../lib/format';

// Shown where a PC or IPC is issued: a ticked box to issue the FS Pilot
// Recurrent Training form with it, when this is the last proficiency check
// before that expires (the backend decides - see lib/linkedExpiry.js).
// onChange(true) means "issue it too".
export function FsRecurrentOffer({ crewMemberId, date, onChange }) {
  const [offer, setOffer] = useState(null);
  const [ticked, setTicked] = useState(true);
  const [failed, setFailed] = useState(false);
  const report = useRef(onChange);
  report.current = onChange;

  useEffect(() => {
    let current = true;
    setOffer(null);
    setTicked(true);
    setFailed(false);
    report.current(false);
    if (!crewMemberId) return undefined;
    api.get(`/api/checks/fs-recurrent/offer?crewMemberId=${crewMemberId}${date ? `&date=${date}` : ''}`)
      .then((found) => {
        if (!current || !found.offer) return;
        setOffer(found);
        report.current(true);
      })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [crewMemberId, date]);

  if (failed) return <div style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '8px 0' }}>Couldn't check whether FS Pilot Recurrent Training is due.</div>;
  if (!offer) return null;
  return (
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, margin: '8px 0', textTransform: 'none', cursor: 'pointer' }}>
      <input
        type="checkbox" style={{ width: 'auto' }} checked={ticked}
        onChange={(e) => { setTicked(e.target.checked); report.current(e.target.checked); }}
      />
      FS Pilot Recurrent Training {offer.dueDate ? `is due ${formatDate(offer.dueDate)}` : 'has no date on file'}. Issue it too?
    </label>
  );
}

// Creates the SA 538 form for the same candidate, date and examiner as the
// PC or IPC just created.
export async function issueFsRecurrent(check) {
  try {
    await api.post('/api/checks', {
      checkType: 'FLIGHT_STANDARDS_RECURRENT_TRAINING',
      appliesTo: 'PILOT',
      assignedTo: check.assignedTo || undefined,
      crewMemberId: check.crewMemberId,
      details: {
        name: check.details?.name || check.crewMemberName || '',
        date: check.details?.date || '',
        assessorId: check.assignedTo || '',
        assessor: check.assignedToName || '',
        assessorArn: check.assignedToArn || '',
      },
    });
  } catch (err) {
    throw new Error(`The PC/IPC form was created, but the FS Pilot Recurrent form was not: ${err.message}`);
  }
}
