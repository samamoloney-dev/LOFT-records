import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { GroundInstructorCheckForm } from './GroundInstructorCheckForm';
import { PersonnelCompetencyCheckForm } from './PersonnelCompetencyCheckForm';

const FORMS = { gic: GroundInstructorCheckForm, pac: PersonnelCompetencyCheckForm };

// The FS staff competency checks given to the logged-in person to conduct.
export function AssignedStaffChecks() {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { api.get('/api/checks/assigned-to-me/staff').then(setList).catch((e) => setError(e.message)); }, []);
  if (error) return <div className="error-text">{error}</div>;
  if (!list) return <div className="page-loading">Loading…</div>;
  if (list.length === 0) return <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No staff checks are waiting for you.</div>;
  return list.map((c) => {
    const Form = FORMS[c.kind];
    return (
      <div key={c.id}>
        <div style={{ fontWeight: 600, margin: '12px 2px 6px' }}>{c.userName}</div>
        <Form userId={c.userId} userName={c.userName} onlyId={c.id} />
      </div>
    );
  });
}
