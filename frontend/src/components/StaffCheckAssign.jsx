import { COMPETENCY_CHECK_ASSESSOR_ROLES } from '../lib/roles';

const canAssess = (s) => COMPETENCY_CHECK_ASSESSOR_ROLES.includes(s.role);

// "Assigned to" on a staff competency check: who is to conduct it. They see it
// under Checks > FS Staff until it is completed.
export function StaffCheckAssign({ staff, candidateId, value, onChange }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-secondary)' }}>
      Assigned to
      <select value={value || ''} onChange={(e) => onChange(e.target.value || null)} style={{ width: 'auto', fontSize: 13, padding: '5px 8px' }}>
        <option value="">Nobody</option>
        {staff.filter((s) => canAssess(s) && s.id !== candidateId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </label>
  );
}
