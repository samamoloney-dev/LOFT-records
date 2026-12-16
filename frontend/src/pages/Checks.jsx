import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { EpChecks } from './EpChecks';
import { SafetyEquipmentChecksList } from './SafetyEquipmentChecks';
import { CaChecks } from './CaChecks';
import { ProficiencyChecks } from './ProficiencyChecks';
import { PilotLineCheck } from './PilotLineCheck';
import { CheckToLinePicker } from './CheckToLinePicker';
import { GroundInstructorCheckForm } from './GroundInstructorCheckForm';
import { PersonnelCompetencyCheckForm } from './PersonnelCompetencyCheckForm';
import { FlightStandardsRecurrentTraining } from './FlightStandardsRecurrentTraining';
import { AssignedStaffChecks } from './AssignedStaffChecks';
import { StaffCheckPicker } from '../components/StaffCheckPicker';
import { TabBar } from '../components/TabBar';
import { CompletedChecksAlert } from '../components/CompletedChecksAlert';
import { OpenCheckDates } from '../components/CheckDateAmend';
import { useAssignedChecks, refreshAssignedChecks } from '../lib/assignedChecks';
import { CHECK_ROLES, CA_CHECK_ROLES, canAmendCheckDate, isGroundInstructorCheckEligible, PERSONNEL_AIR_COMPETENCY_ROLES } from '../lib/roles';

const ADMIN_ROLES = ['HOTC', 'HOFO', 'FLIGHT_OPS_ADMIN', 'ALTERNATE'];

export function Checks() {
  const { user } = useAuth();
  // Red numbered circles: check forms issued to this person, on the tab they're on.
  const assigned = useAssignedChecks();
  const tabCount = (top, tab) => assigned.tabs[`${top}/${tab}`] || 0;
  // Simulator-only staff can reach the Pilots tab, but only its IPC/PC
  // sub-tabs - not Emergency Procedures.
  const isSimulatorOnly = user.role === 'SIMULATOR_ONLY';
  // Only staff holding the CASA 121.010 approval - the Emergency procedures
  // tick on their FS Staff profile - conduct Emergency Procedures, wet drills
  // (Life Jacket), Smoke & Fire and F100 Slide training, for both pilots and
  // cabin attendants, whatever their role (mirrors lib/checkAccess.js
  // isEligibleForCheck and backend/src/lib/epApproval.js).
  const hasEpAccess = (user.checkAccess || []).includes('EMERGENCY_PROCEDURES');
  // Line Check / Check to Line checkAccess ticks let a Check Captain (whose
  // whole purpose is conducting Line Checks) or a Training Captain reach
  // these tabs even though CC/TRAINING_CAPTAIN aren't in the blanket-access
  // CHECK_ROLES list - mirrors the EP tick pattern above and backend/src/
  // routes/checks.js canAccessCheckType's PILOT_LINE_CHECK branch. Excluded
  // for Simulator Only staff regardless of any tick, same as EP.
  const hasLineCheckAccess = (user.checkAccess || []).includes('LINE_CHECK');
  const hasCheckToLineAccess = (user.checkAccess || []).includes('CHECK_TO_LINE');
  const canAccessPilotChecks = CHECK_ROLES.includes(user.role) || isSimulatorOnly;
  const canAccessPilotEp = !isSimulatorOnly && (CHECK_ROLES.includes(user.role) || hasEpAccess);
  const canAccessPilotLineCheck = !isSimulatorOnly && (CHECK_ROLES.includes(user.role) || hasLineCheckAccess);
  const canAccessPilotCtl = !isSimulatorOnly && (CHECK_ROLES.includes(user.role) || hasCheckToLineAccess);
  const canAccessPilots = canAccessPilotChecks || canAccessPilotEp || canAccessPilotLineCheck || canAccessPilotCtl;
  const canAccessEpForCa = CHECK_ROLES.includes(user.role) || hasEpAccess;
  const canAccessCaOnly = CA_CHECK_ROLES.includes(user.role);
  const canAccessCabinAttendants = canAccessEpForCa || canAccessCaOnly;
  // Mirrors backend canAccessChecks (CHECK_ROLES) - the same staff who can
  // create/edit a Ground Instructor Check or Personnel (Air) Competency
  // Check, so Examiners aren't locked out of a tab they're allowed to use.
  const canAccessOthers = CHECK_ROLES.includes(user.role);

  const topTabs = [
    canAccessPilots && { key: 'pilots', label: 'Pilots', badge: assigned.tops.pilots },
    canAccessCabinAttendants && { key: 'cabin-attendants', label: 'Cabin Attendants', badge: assigned.tops['cabin-attendants'] },
    canAccessOthers && { key: 'others', label: 'Others' },
    assigned.tops.staff > 0 && { key: 'staff', label: 'FS Staff', badge: assigned.tops.staff },
  ].filter(Boolean);

  const [topTab, setTopTab] = useState(topTabs[0]?.key);

  // Grouped by kind, so nine check types read at a glance.
  const SIM = 'Simulator';
  const LINE = 'Line';
  const SAFETY = 'Safety and emergency';
  const pilotTabs = [
    canAccessPilotChecks && { key: 'ipc', label: 'IPC', group: SIM, badge: tabCount('pilots', 'ipc') },
    canAccessPilotChecks && { key: 'pc', label: 'PC', group: SIM, badge: tabCount('pilots', 'pc') },
    // SA 538 - assesses a Training Captain/Check Captain/Examiner's own
    // instructional technique during simulator sessions, same checkers who
    // can reach the other pilot check forms here (see checks.js
    // canAccessCheckType's FLIGHT_STANDARDS_RECURRENT_TRAINING branch).
    canAccessPilotChecks && { key: 'fsRecurrent', label: 'FS Recurrent', group: SIM, badge: tabCount('pilots', 'fsRecurrent') },
    canAccessPilotLineCheck && { key: 'linecheck', label: 'Line Check', group: LINE, badge: tabCount('pilots', 'linecheck') },
    canAccessPilotCtl && { key: 'ctl', label: 'Check to Line', group: LINE, badge: tabCount('pilots', 'ctl') },
    canAccessPilotEp && { key: 'ep', label: 'Emergency Procedures', group: SAFETY, badge: tabCount('pilots', 'ep') },
    canAccessPilotEp && { key: 'lifeJacket', label: 'Life Jacket', group: SAFETY, badge: tabCount('pilots', 'lifeJacket') },
    canAccessPilotEp && { key: 'smokeFire', label: 'Smoke & Fire', group: SAFETY, badge: tabCount('pilots', 'smokeFire') },
    canAccessPilotEp && { key: 'f100Slide', label: 'F100 Slide', group: SAFETY, badge: tabCount('pilots', 'f100Slide') },
  ].filter(Boolean);
  const [pilotTab, setPilotTab] = useState(pilotTabs[0]?.key);

  const caTabs = [
    canAccessEpForCa && { key: 'ep', label: 'Emergency Procedures', group: SAFETY, badge: tabCount('cabin-attendants', 'ep') },
    canAccessEpForCa && { key: 'lifeJacket', label: 'Life Jacket', group: SAFETY, badge: tabCount('cabin-attendants', 'lifeJacket') },
    canAccessEpForCa && { key: 'smokeFire', label: 'Smoke & Fire', group: SAFETY, badge: tabCount('cabin-attendants', 'smokeFire') },
    canAccessEpForCa && { key: 'f100Slide', label: 'F100 Slide', group: SAFETY, badge: tabCount('cabin-attendants', 'f100Slide') },
    canAccessCaOnly && { key: 'ctl', label: 'Check to Line', group: LINE, badge: tabCount('cabin-attendants', 'ctl') },
    canAccessCaOnly && { key: 'linecheck', label: 'Line Check', group: LINE, badge: tabCount('cabin-attendants', 'linecheck') },
  ].filter(Boolean);
  const [caTab, setCaTab] = useState(caTabs[0]?.key);
  // Keep the red circles current as you move between tabs (e.g. after
  // finishing a form and coming back to the list).
  useEffect(() => { refreshAssignedChecks(); }, [topTab, pilotTab, caTab]);

  const othersTabs = [
    { key: 'gic', label: 'Ground Instructor Check' },
    { key: 'pac', label: 'Personnel (Air) Competency Check' },
  ];
  const [othersTab, setOthersTab] = useState(othersTabs[0]?.key);

  // Bumped when a date is changed from the open-forms list, so whatever form
  // list is showing below reloads with the new date.
  const [dateRevision, setDateRevision] = useState(0);

  return (
    <div className="checks-page">
      <CompletedChecksAlert />
      {canAmendCheckDate(user) && <OpenCheckDates onChanged={() => setDateRevision((n) => n + 1)} />}
      {topTabs.length > 0 && <TabBar tabs={topTabs} active={topTab} onSelect={setTopTab} />}

      <div key={dateRevision}>
      {topTab === 'pilots' && canAccessPilots && (
        <div>
          <TabBar tabs={pilotTabs} active={pilotTab} onSelect={setPilotTab} />
          {pilotTab === 'ipc' && canAccessPilotChecks && <ProficiencyChecks variant="IPC_PC" label="IPC" />}
          {pilotTab === 'pc' && canAccessPilotChecks && <ProficiencyChecks variant="PC" label="Proficiency Check" />}
          {pilotTab === 'ep' && canAccessPilotEp && <EpChecks appliesTo="PILOT" />}
          {pilotTab === 'lifeJacket' && canAccessPilotEp && <SafetyEquipmentChecksList configKey="LIFE_JACKET" appliesTo="PILOT" />}
          {pilotTab === 'smokeFire' && canAccessPilotEp && <SafetyEquipmentChecksList configKey="SMOKE_FIRE_TRAINING" appliesTo="PILOT" />}
          {pilotTab === 'f100Slide' && canAccessPilotEp && <SafetyEquipmentChecksList configKey="F100_SLIDE_TRAINING" appliesTo="PILOT" />}
          {pilotTab === 'linecheck' && canAccessPilotLineCheck && <PilotLineCheck />}
          {pilotTab === 'ctl' && canAccessPilotCtl && <CheckToLinePicker traineeType="PILOT" />}
          {pilotTab === 'fsRecurrent' && canAccessPilotChecks && <FlightStandardsRecurrentTraining />}
        </div>
      )}

      {topTab === 'cabin-attendants' && canAccessCabinAttendants && (
        <div>
          <TabBar tabs={caTabs} active={caTab} onSelect={setCaTab} />
          {caTab === 'ep' && canAccessEpForCa && <EpChecks appliesTo="CABIN_ATTENDANT" />}
          {caTab === 'lifeJacket' && canAccessEpForCa && <SafetyEquipmentChecksList configKey="LIFE_JACKET" appliesTo="CABIN_ATTENDANT" />}
          {caTab === 'smokeFire' && canAccessEpForCa && <SafetyEquipmentChecksList configKey="SMOKE_FIRE_TRAINING" appliesTo="CABIN_ATTENDANT" />}
          {caTab === 'f100Slide' && canAccessEpForCa && <SafetyEquipmentChecksList configKey="F100_SLIDE_TRAINING" appliesTo="CABIN_ATTENDANT" />}
          {caTab === 'ctl' && canAccessCaOnly && <CheckToLinePicker traineeType="CABIN_ATTENDANT" />}
          {caTab === 'linecheck' && canAccessCaOnly && <CaChecks />}
        </div>
      )}

      {topTab === 'staff' && <AssignedStaffChecks />}

      {topTab === 'others' && canAccessOthers && (
        <div>
          <TabBar tabs={othersTabs} active={othersTab} onSelect={setOthersTab} />
          {othersTab === 'gic' && (
            <StaffCheckPicker
              roles={isGroundInstructorCheckEligible}
              description="Select a staff member to view or complete their Ground Instructor Competency Check."
              renderForm={(s) => <GroundInstructorCheckForm userId={s.id} userName={s.name} />}
            />
          )}
          {othersTab === 'pac' && (
            <StaffCheckPicker
              roles={PERSONNEL_AIR_COMPETENCY_ROLES}
              description="Select a staff member to view or complete their Flight Standards Personnel (Air) Competency Check."
              renderForm={(s) => <PersonnelCompetencyCheckForm userId={s.id} userName={s.name} />}
            />
          )}
        </div>
      )}
      </div>
    </div>
  );
}
