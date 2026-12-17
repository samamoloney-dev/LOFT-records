import { useEffect, useState } from 'react';
import { Routes, Route, NavLink, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { api } from './api/client';
import { ProtectedRoute } from './components/ProtectedRoute';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Trainees } from './pages/Trainees';
import { TraineeDetail } from './pages/TraineeDetail';
import { Archive } from './pages/Archive';
import { Staff } from './pages/Staff';
import { FsStaff } from './pages/FsStaff';
import { Checks } from './pages/Checks';
import { Crew } from './pages/Crew';
import { CrewDetail } from './pages/CrewDetail';
import { CurrencyOverview } from './pages/CurrencyOverview';
import { Planning } from './pages/Planning';
import { SyllabusAdmin, ContentApprovalAlert } from './pages/SyllabusAdmin';
import { ContinuousImprovement } from './pages/ContinuousImprovement';
import { MeetingMinutesList, MeetingMinutesDetail, MeetingMinutesAlert } from './pages/MeetingMinutes';
import { CertificateGenerator } from './pages/CertificateGenerator';
import { OverdueCheckAlert } from './components/OverdueCheckAlert';
import { ChangePassword } from './components/ChangePassword';
import { formatUserRole } from './lib/format';
import { CONTINUOUS_IMPROVEMENT_ROLES, UPGRADE_CHECKER_ROLES, canAccessCertificates, canAccessChecksTab } from './lib/roles';
import { FsUpgrades } from './pages/FsUpgrades';
import { useAssignedChecks, refreshAssignedChecks } from './lib/assignedChecks';
import { AppTabs } from './components/AppTabs';
import { InstallHint } from './components/InstallHint';
import { OfflineBar } from './components/OfflineBar';
import { prepareOffline } from './lib/offlinePrepare';
import { getOfflineState } from './lib/offline';

const ADMIN_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE'];
// Every staff role - meeting minutes is for the whole operation, trainees
// (who have their own restricted self-login view) excepted.
const NON_TRAINEE_ROLES = [
  'HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE', 'EXAMINER',
  'TRAINING_CAPTAIN', 'CA_TRAINER', 'CA_CHECKER', 'CA_MANAGER', 'GROUND_INSTRUCTOR', 'CC', 'SIMULATOR_ONLY',
];
// Cabin Attendant Manager gets Crew tab access too, but scoped to cabin
// attendant records only (see crew.js forbiddenForCaManager) and Syllabus
// Admin access scoped to cabin attendant fleets (see syllabus.js/
// ground-school.js approval-queue gating for non-HOTC editors).
const CREW_VISIBLE_ROLES = [...ADMIN_ROLES, 'CA_MANAGER'];
const SYLLABUS_ADMIN_ROLES = [...ADMIN_ROLES, 'CA_MANAGER'];

// A red count badge on the Checks nav tab - "an IPC/PC/EP/Line Check/Check
// to Line just finished, go update the crew's records" (see checks.js
// GET /alerts/count and Checks.jsx's own "Mark reviewed" banner, which
// clears it). Deliberately narrower than canAccessChecksTab (lib/roles.js -
// which governs who can even see the Checks tab) - completed-check
// notifications go to HOTC, HOFO and Flight Ops Admin only, per the
// operator's explicit request.
const CHECK_NOTIFICATION_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN'];
function useChecksAlertCount(role) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!CHECK_NOTIFICATION_ROLES.includes(role)) return;
    api.get('/api/checks/alerts/count').then((d) => setCount(d.count)).catch(() => {});
  }, [role]);
  return count;
}

function ChecksAlertBadge({ count }) {
  if (count === 0) return null;
  return (
    <span
      style={{
        display: 'inline-block', marginLeft: 5, minWidth: 16, height: 16, borderRadius: 8,
        background: '#c0392b', color: '#fff', fontSize: 10, fontWeight: 700,
        textAlign: 'center', lineHeight: '16px', padding: '0 4px',
      }}
    >{count}</span>
  );
}

// The server refuses the Safety Manager's changes to check and training records
// (backend lib/viewOnlyChecks.js) - say so before they try.
function ViewOnlyNotice({ user }) {
  const { pathname } = useLocation();
  if (user.roleTitle !== 'Safety Manager' || !/^\/(checks|trainees|fs-staff)/.test(pathname)) return null;
  return <div className="card" style={{ background: 'var(--bg-accent)', fontSize: 13 }}>View only: you can read and print check and training records, but not fill them in or sign them.</div>;
}

function Shell({ children }) {
  const { user, logout } = useAuth();
  const location = useLocation();
  // The Checks item's red circle = completed checks waiting for an admin to
  // review (admins only) plus check forms issued to this person to conduct.
  const assignedChecks = useAssignedChecks();
  const checksAlertCount = useChecksAlertCount(user.role) + assignedChecks.total;
  useEffect(() => { refreshAssignedChecks(); }, [location.pathname]);
  // Cabin attendant records are saved on the phone a little after opening the
  // app, and again if the copy is more than half an hour old, so they open
  // without signal (see lib/offline.js).
  useEffect(() => {
    if (user.role === 'TRAINEE') return undefined;
    const timer = setTimeout(() => {
      const saved = getOfflineState().prepared;
      if (!saved || Date.now() - saved.at > 30 * 60 * 1000) prepareOffline();
    }, 3000);
    return () => clearTimeout(timer);
  }, [user.id, user.role]);

  // One list drives both the desktop sidebar links and the phone's bottom tab
  // bar (AppTabs), so the two can never drift apart.
  const navItems = [
    ADMIN_ROLES.includes(user.role) && { to: '/', end: true, label: 'Home' },
    // Simulator Only instructors check already-qualified crew in the sim
    // (IPC/PC), not raw LOFT trainees - per the operator's explicit
    // request, they have no need for this tab.
    user.role !== 'SIMULATOR_ONLY' && { to: '/trainees', label: 'LOFT Trainees' },
    CREW_VISIBLE_ROLES.includes(user.role) && { to: '/crew', label: 'Crew' },
    ADMIN_ROLES.includes(user.role) && { to: '/currency', label: 'Currency Overview' },
    ADMIN_ROLES.includes(user.role) && { to: '/planning', label: 'Planning' },
    canAccessChecksTab(user) && { to: '/checks', label: checksAlertCount > 0 ? `Checks (${checksAlertCount})` : 'Checks' },
    ADMIN_ROLES.includes(user.role) && { to: '/fs-staff', label: 'FS Staff' },
    ADMIN_ROLES.includes(user.role) && { to: '/staff', label: 'Resources' },
    // Upgrade checkers (Check Captain, Examiner, Check Cabin Attendant, Cabin
    // Attendant Manager) run Upgrade Records but have no Resources tab - this
    // gives them just the upgrades, nothing else from Resources. Admins reach
    // the same panel under Resources > Upgrades.
    !ADMIN_ROLES.includes(user.role) && UPGRADE_CHECKER_ROLES.includes(user.role) && { to: '/fs-upgrades', label: 'FS Upgrades' },
    CONTINUOUS_IMPROVEMENT_ROLES.includes(user.role) && { to: '/continuous-improvement', label: 'Continuous Improvement' },
    SYLLABUS_ADMIN_ROLES.includes(user.role) && { to: '/syllabus', label: 'Edit Forms' },
    ADMIN_ROLES.includes(user.role) && { to: '/archive', label: 'Archive' },
    canAccessCertificates(user) && { to: '/certificates', label: 'Certificates' },
    user.role !== 'TRAINEE' && { to: '/meeting-minutes', label: 'Meeting Minutes' },
  ].filter(Boolean);

  const current = navItems.find((item) => (item.end ? location.pathname === item.to : location.pathname.startsWith(item.to)));

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="top-bar">
          <span className="brand">Flight Standards System</span>
          <span className="page-title">{current?.label.replace(/ \(\d+\)$/, '') || 'Flight Standards'}</span>
          <span className="user-label">{user.name} · {user.roleTitle || formatUserRole(user.role)}</span>
        </div>

        <nav className="top-nav">
          {navItems.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end}>
              {item.to === '/checks' ? 'Checks' : item.label}
              {item.to === '/checks' && <ChecksAlertBadge count={checksAlertCount} />}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="sidebar-footer">
        <ChangePassword />
        <button onClick={logout}>Sign out</button>
      </div>
      <main className="main-content">
        <InstallHint />
        <OfflineBar />
        {user.role !== 'TRAINEE' && <OverdueCheckAlert />}
        <ViewOnlyNotice user={user} />
        {user.role !== 'TRAINEE' && <MeetingMinutesAlert />}
        {user.role !== 'TRAINEE' && <ContentApprovalAlert />}
        {children}
      </main>
      <AppTabs
        items={navItems} checksCount={checksAlertCount} onSignOut={logout}
        userLabel={`${user.name} · ${user.roleTitle || formatUserRole(user.role)}`}
      />
    </div>
  );
}

function Home() {
  const { user } = useAuth();
  if (user.role === 'TRAINEE' && user.traineeId) {
    return <Navigate to={`/trainees/${user.traineeId}`} replace />;
  }
  // The Home Dashboard is an operations view for HOTC/HOFO/Flight Ops
  // Admin/Alternate only - every other role keeps landing on the flat
  // trainee list, same as before this existed - except Simulator Only,
  // who has no need for LOFT Trainees at all (see the nav item/route
  // guard above) and lands on Checks, their actual work area, instead.
  if (ADMIN_ROLES.includes(user.role)) return <Dashboard />;
  if (user.role === 'SIMULATOR_ONLY') return <Navigate to="/checks" replace />;
  return <Trainees />;
}

// Mirrors Home()'s own TRAINEE-redirect guard so a trainee can't reach the
// full roster by navigating to /trainees directly.
function TraineesPage() {
  const { user } = useAuth();
  if (user.role === 'TRAINEE' && user.traineeId) {
    return <Navigate to={`/trainees/${user.traineeId}`} replace />;
  }
  return <Trainees />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        path="/*"
        element={
          <ProtectedRoute>
            <Shell>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/trainees" element={<ProtectedRoute allow={(u) => u.role !== 'SIMULATOR_ONLY'}><TraineesPage /></ProtectedRoute>} />
                <Route path="/trainees/:id" element={<TraineeDetail />} />
                <Route path="/syllabus" element={<ProtectedRoute roles={SYLLABUS_ADMIN_ROLES}><SyllabusAdmin /></ProtectedRoute>} />
                <Route path="/archive" element={<ProtectedRoute roles={['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE']}><Archive /></ProtectedRoute>} />
                <Route path="/certificates" element={<ProtectedRoute allow={canAccessCertificates}><CertificateGenerator /></ProtectedRoute>} />
                <Route path="/staff" element={<ProtectedRoute roles={['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE']}><Staff /></ProtectedRoute>} />
                <Route path="/fs-upgrades" element={<ProtectedRoute roles={UPGRADE_CHECKER_ROLES}><FsUpgrades /></ProtectedRoute>} />
                <Route path="/fs-staff" element={<ProtectedRoute roles={['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE']}><FsStaff /></ProtectedRoute>} />
                <Route path="/checks" element={<Checks />} />
                <Route path="/crew" element={<ProtectedRoute roles={CREW_VISIBLE_ROLES}><Crew /></ProtectedRoute>} />
                <Route path="/crew/:id" element={<ProtectedRoute roles={CREW_VISIBLE_ROLES}><CrewDetail /></ProtectedRoute>} />
                <Route path="/currency" element={<ProtectedRoute roles={['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE']}><CurrencyOverview /></ProtectedRoute>} />
                <Route path="/planning" element={<ProtectedRoute roles={['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE']}><Planning /></ProtectedRoute>} />
                <Route path="/continuous-improvement" element={<ProtectedRoute roles={CONTINUOUS_IMPROVEMENT_ROLES}><ContinuousImprovement /></ProtectedRoute>} />
                <Route path="/meeting-minutes" element={<ProtectedRoute roles={NON_TRAINEE_ROLES}><MeetingMinutesList /></ProtectedRoute>} />
                <Route path="/meeting-minutes/:id" element={<ProtectedRoute roles={NON_TRAINEE_ROLES}><MeetingMinutesDetail /></ProtectedRoute>} />
              </Routes>
            </Shell>
          </ProtectedRoute>
        }
      />
    </Routes>
  );
}
