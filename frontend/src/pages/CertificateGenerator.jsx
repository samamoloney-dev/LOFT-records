import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { openCertificateWindow } from '../lib/print';
import { buildCertificateHtml } from '../lib/printBuilders';
import { perthToday } from '../lib/localDate';
import { DateInput } from '../components/DateInput';

const todayIso = () => perthToday();
const OTHER = 'OTHER';
const GROUPS = [['PILOT', 'Pilots'], ['CABIN_ATTENDANT', 'Cabin crew']];

// Standalone certificate tool, matching the operator's Skippers paper
// certificate template - pick the crew member (or type another name), tick
// whichever course(s) were completed, set the validity dates, then print it or
// file it on their profile. Deliberately manual/decoupled from any
// specific check record (unlike an earlier version of this that derived
// everything from a completed Emergency Procedures/Life Jacket/Smoke &
// Fire/F100 Slide check) - the operator asked for the simpler version,
// since it works for any crew member regardless of whether a matching
// check exists in this app at all. The checklist itself is admin-editable
// from the Syllabus tab (see SyllabusAdmin.jsx CertificateChecklistSection)
// rather than fixed in source.
export function CertificateGenerator() {
  const [checklist, setChecklist] = useState([]);
  const [people, setPeople] = useState([]);
  // A crew member's id, OTHER to type a name, or nothing chosen yet.
  const [chosen, setChosen] = useState('');
  const [typedName, setTypedName] = useState('');
  const [saved, setSaved] = useState(null);
  const [saving, setSaving] = useState(false);
  const [ticked, setTicked] = useState([]);
  const [validFrom, setValidFrom] = useState(todayIso());
  const [validTo, setValidTo] = useState('');
  // Explicit "No Expiry" toggle - per the operator's explicit request,
  // rather than leaving the date field blank meaning the same thing
  // implicitly (which read as an unfinished field, not a deliberate
  // choice, e.g. for a once-off course like Life Jacket Training that
  // never needs renewing).
  const [noExpiry, setNoExpiry] = useState(false);
  const [assessorName, setAssessorName] = useState('');
  const [error, setError] = useState(null);

  useEffect(() => {
    api.get('/api/certificate-checklist').then(setChecklist).catch((e) => setError(e.message));
    api.get('/api/certificate-checklist/people').then(setPeople).catch((e) => setError(e.message));
  }, []);

  const person = people.find((p) => p.id === chosen);
  const name = chosen === OTHER ? typedName : person?.name || '';
  // The saved notice belongs to what was on screen when it was saved.
  useEffect(() => { setSaved(null); }, [chosen, ticked, validFrom, validTo, noExpiry, assessorName]);

  async function saveToProfile() {
    setError(null);
    setSaving(true);
    try {
      const { crewName } = await api.post('/api/certificate-checklist/file', {
        crewMemberId: person.id, itemIds: ticked, validFrom, validTo: noExpiry || !validTo ? null : validTo, assessorName,
      });
      setSaved(`Saved to ${crewName}'s Documents tab.`);
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  function toggle(id) {
    setTicked((t) => (t.includes(id) ? t.filter((k) => k !== id) : [...t, id]));
  }

  function generate(e) {
    e.preventDefault();
    openCertificateWindow(`Certificate - ${name}`, buildCertificateHtml({
      name,
      items: checklist,
      tickedKeys: ticked,
      validFrom: validFrom ? new Date(validFrom) : null,
      validTo: noExpiry || !validTo ? null : new Date(validTo),
      assessorName,
    }));
  }

  return (
    <div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: '1rem' }}>
        Generate a Skippers completion certificate for any crew member - tick whichever course(s) were completed, set the validity dates, and print.
        The checklist itself is managed from the Syllabus tab's Certificate Checklist section.
      </div>
      {error && <div className="error-text">{error}</div>}
      <form className="card" onSubmit={generate}>
        <div className="field">
          <label htmlFor="certificate-name">Name</label>
          <select id="certificate-name" value={chosen} onChange={(e) => setChosen(e.target.value)} required>
            <option value="">Choose a crew member</option>
            {GROUPS.map(([type, label]) => (
              <optgroup key={type} label={label}>
                {people.filter((p) => p.type === type).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </optgroup>
            ))}
            <option value={OTHER}>Someone else (type the name)</option>
          </select>
          {chosen === OTHER && (
            <input style={{ marginTop: 6 }} value={typedName} onChange={(e) => setTypedName(e.target.value)} placeholder="Name on the certificate" aria-label="Name on the certificate" required />
          )}
        </div>
        <div className="field">
          <label>Course(s) completed</label>
          {checklist.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Loading checklist…</div>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {checklist.map((item) => (
              <label key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={ticked.includes(item.id)} onChange={() => toggle(item.id)} />
                {item.label}
              </label>
            ))}
          </div>
        </div>
        <div className="grid2">
          <div className="field"><label>Valid From</label><DateInput value={validFrom} onChange={(e) => setValidFrom(e.target.value)} /></div>
          <div className="field">
            <label>Expiry (Valid To)</label>
            <DateInput value={validTo} disabled={noExpiry} onChange={(e) => setValidTo(e.target.value)} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox" style={{ width: 'auto' }} checked={noExpiry}
                onChange={(e) => { setNoExpiry(e.target.checked); if (e.target.checked) setValidTo(''); }}
              />
              No Expiry
            </label>
          </div>
        </div>
        <div className="field"><label>Assessor name</label><input value={assessorName} onChange={(e) => setAssessorName(e.target.value)} /></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="submit" className="primary" disabled={!name.trim() || ticked.length === 0}>Generate Certificate</button>
          <button type="button" disabled={!person || ticked.length === 0 || !validFrom || saving || !!saved} onClick={saveToProfile}>Save to their profile</button>
          {saved && <span role="status" style={{ fontSize: 13 }}>{saved}</span>}
        </div>
      </form>
    </div>
  );
}
