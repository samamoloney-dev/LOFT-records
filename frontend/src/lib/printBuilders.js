// Pure HTML-building functions extracted from each check form's own
// printCheck()/printForm() (EpChecks.jsx, CaChecks.jsx, ProficiencyChecks.jsx,
// PilotLineCheck.jsx, CtlForm.jsx, CaptainInTrainingForm.jsx,
// LandingAssessmentForm.jsx, UpgradeRecordForm.jsx,
// GroundInstructorCheckForm.jsx, PersonnelCompetencyCheckForm.jsx,
// ArchivedFlights.jsx) - each of those still calls its own builder here and
// then openPrintWindow, unchanged from the caller's point of view. Split out
// so a combined "Print user's file" (see CrewDetail.jsx's printCrewFile) can
// build the exact same per-form HTML without needing that form's own
// interactive component mounted - just the same data each already fetches
// (the check/form record itself plus its check-form-items catalogue).
import { caSheetFor, DASH8_REQUIRED_ON_FLIGHT } from './caSheets';
import {
  section, signatureBlock, resultBadge, formTitleRow, fieldGrid,
  checklistTable, balancedChecklist, seatCheckBox, labeledRowGroup, tickTable,
} from './print';
import { formatDate, formatUserRole } from './format';
import { competencyStatus } from './dueStatus';
import { visibleCheckFormItems } from './checkFormItems';
import { SKIPPERS_LOGO_DATA_URI } from '../assets/skippersLogo';
import { referenceDocLine, formFooterText } from './referenceDocs';

// The "Check conducted IAW specific Instructor Reference Documents DOC###" line
// printed under each form's title - see lib/referenceDocs.js.
const refLine = (formKey, revision) => `<div class="meta">${formFooterText(formKey, revision)} · ${referenceDocLine(formKey)}</div><span data-form-key="${formKey}" data-form-revision="${revision || ''}" style="display:none"></span>`;
// Just the form number and revision, for forms with no instructor reference line.
export const formLine = (formKey) => `<div class="meta">${formFooterText(formKey)}</div><span data-form-key="${formKey}" style="display:none"></span>`;

// ---- Emergency Procedures (EpChecks.jsx) ----
export function buildEpCheckHtml(check, epItems) {
  const d = check.details || {};
  const itemRows = visibleCheckFormItems(epItems, d.items).map((item) => [item.description, d.items?.[item.id] === 'S' ? '✓' : d.items?.[item.id] === 'X' ? '✗' : d.items?.[item.id] === 'N' ? 'N (Not Tested)' : '']);
  return `
    <h1>Emergency Procedures Check</h1>
    <div class="meta">${d.name || ''} · ${d.date ? formatDate(d.date) : ''} · ${(d.types || []).join(', ') || 'No type selected'}</div>
    ${refLine('EMERGENCY_PROCEDURES')}
    ${section('Details', [
      ['Aircraft type', d.actype],
      ['Assessor', d.assessor],
      ['Assigned to', check.assignedToName ? `${check.assignedToName}${check.assignedToArn ? ` (ARN ${check.assignedToArn})` : ''}` : 'Unassigned'],
    ])}
    ${section('Assessment items', itemRows)}
    ${section('Assessment', [
      ['Scenarios selected', d.scenarios],
      ['Comments', d.comments],
      ['Overall assessment', resultBadge(check.result)],
      ['Overall score', check.score],
    ])}
    <div class="disclaimer">We, the undersigned, do hereby mutually agree upon and accept the comment written in this document as being a correct and honest account of the performance of the Applicant in each and every procedure carried out.</div>
    ${signatureBlock([['Assessor signature', d.assessorSig], ['Candidate signature', d.candidateSig]])}
  `;
}

// ---- SA 538 Flight Standards Pilot Recurrent Training (FlightStandardsRecurrentTraining.jsx) ----
// No Pass/Fail on the paper form - just each criteria ticked Completed,
// comments and two signatures, so there's no resultBadge/score row here
// unlike buildEpCheckHtml above.
export function buildFlightStandardsRecurrentTrainingHtml(check, items) {
  const d = check.details || {};
  const itemRows = visibleCheckFormItems(items, d.items).map((item) => ({ description: item.description, tick: d.items?.[item.id] ? '✓' : '' }));
  return `
    <h1>Flight Standards Pilot Recurrent Training</h1>
    <div class="meta">${d.name || ''} · ${d.date ? formatDate(d.date) : ''}</div>
    ${refLine('FLIGHT_STANDARDS_RECURRENT_TRAINING')}
    ${section('Details', [
      ['Assessor', d.assessor],
      ['Assigned to', check.assignedToName ? `${check.assignedToName}${check.assignedToArn ? ` (ARN ${check.assignedToArn})` : ''}` : 'Unassigned'],
    ])}
    ${tickTable(itemRows)}
    ${section('Assessor comments', [['Comments', d.comments]])}
    ${signatureBlock([['Assessor signature', d.assessorSig], ['Candidate signature', d.candidateSig]])}
  `;
}

// ---- Completion certificate (CertificateGenerator.jsx) ----
// Matches the operator's own Skippers paper certificate template. `items`
// is the admin-editable master checklist (see SyllabusAdmin.jsx
// CertificateChecklistSection / GET /api/certificate-checklist) - no
// longer a fixed list hardcoded here, per the operator's explicit request
// to add/remove courses from the Syllabus tab as required. Manually driven
// (name, which line(s) were completed, validity dates) rather than derived
// from a specific check record - works for any crew member regardless of
// whether a matching check exists in this app at all.
export function buildCertificateHtml({ name, items, tickedKeys, validFrom, validTo, assessorName }) {
  const ticked = new Set(tickedKeys);
  // Only the ticked course(s) actually appear on the printed certificate -
  // per the operator's explicit request, not the full master checklist
  // with unticked boxes alongside them - and as plain wording, with no
  // checkbox glyph at all, since a line that's there at all already means
  // it was completed.
  const checklistHtml = items
    .filter((item) => ticked.has(item.id))
    .map((item) => `<div>${item.label}</div>`)
    .join('');
  return `
    <img class="cert-logo" src="${SKIPPERS_LOGO_DATA_URI}" alt="Skippers" />
    <div class="cert-intro">This is to certify that</div>
    <div class="cert-name">${(name || '').toUpperCase()}</div>
    <div class="cert-subheading">Has successfully completed the following</div>
    <div class="cert-checklist">${checklistHtml}</div>
    <div class="cert-conducted">Conducted by Skippers Aviation PTY LTD</div>
    <div class="cert-footer-row">
      <div class="cert-dates">
        <div><b>Valid From</b> ${validFrom ? formatDate(validFrom) : '—'}</div>
        <div><b>Valid To</b> ${validTo ? formatDate(validTo) : 'No expiry'}</div>
      </div>
      <div class="cert-sig">
        <div class="watermark">S.A. SIGNATURE</div>
        <div class="sig-name">${assessorName || ' '}</div>
        <div class="sig-role">Assessor</div>
      </div>
    </div>
  `;
}

// ---- Cabin Attendant Line Check (CaChecks.jsx) ----
export function buildCaLineCheckHtml(check, caItems, ntsMarkers) {
  const d = check.details || {};
  const itemRows = visibleCheckFormItems(caItems, d.items).map((item) => [item.description, d.items?.[item.id] === 'S' ? '✓' : d.items?.[item.id] === 'X' ? '✗' : d.items?.[item.id] === 'N' ? 'N/A' : '']);
  const visibleNtsMarkers = ntsMarkers.filter((m) => !m.archived || d.nts?.[`score-${m.id}`] !== undefined || d.nts?.[`code-${m.id}`] !== undefined);
  const ntsRows = visibleNtsMarkers.map((m) => [m.description, `Score ${d.nts?.[`score-${m.id}`] || '—'} · Code ${d.nts?.[`code-${m.id}`] || '—'}`]);
  return `
    <h1>Cabin Attendant Line Check (SA 540)</h1>
    <div class="meta">${d.name || ''} · ${d.actype || 'No aircraft type'} · ${d.date ? formatDate(d.date) : ''}</div>
    ${refLine('CABIN_ATTENDANT_LINE_CHECK')}
    ${section('Details', [
      ['Assessor', d.assessor],
      ['Assessor ARN', d.assessorArn],
      ['Assigned to', check.assignedToName ? `${check.assignedToName}${check.assignedToArn ? ` (ARN ${check.assignedToArn})` : ''}` : 'Unassigned'],
      ['In-flight service', d.serviceMode === 'demo' ? 'Demonstrated' : d.serviceMode === 'desc' ? 'Described' : ''],
    ])}
    ${section('Assessment', itemRows)}
    ${section('Non Technical Skill Assessment', ntsRows)}
    ${section('Result', [
      ['Comments', d.comments],
      ['Overall assessment', resultBadge(check.result)],
      ['Overall score', check.score],
    ])}
    ${signatureBlock([['Assessor signature', d.assessorSig], ['Candidate signature', d.candidateSig]])}
  `;
}

// ---- IPC / Proficiency Check (ProficiencyChecks.jsx) ----
const VARIANT_LABELS = { PC: 'Proficiency Check', IPC_PC: 'IPC and Proficiency Check' };
const RECURRENT_SECTION = 'Recurrent Training (121.50 (1B))';
const KNOWLEDGE_SECTION = 'Knowledge requirements (Ground Component)';

function groupFlightSections(items) {
  const bySection = new Map();
  for (const item of items) {
    if (item.section === RECURRENT_SECTION || item.section === KNOWLEDGE_SECTION) continue;
    if (!bySection.has(item.section)) bySection.set(item.section, []);
    bySection.get(item.section).push(item);
  }
  return [...bySection.entries()].map(([sectionName, sectionItems]) => ({ section: sectionName, items: sectionItems }));
}
function pcResultMark(v) {
  return v === 'S' ? '✓' : v === 'X' ? '✗' : v === 'N' ? 'N/A' : '';
}
function itemLetter(i) {
  return String.fromCharCode(97 + i);
}

export function buildProficiencyCheckHtml(check, pcItems) {
  const d = check.details || {};
  const isIpc = d.variant === 'IPC_PC';
  const results = d.results || {};
  const seatCheck = Array.isArray(d.seatCheck) ? d.seatCheck : (d.seatCheck ? [d.seatCheck] : []);
  const allRecurrentItems = pcItems.filter((item) => item.section === RECURRENT_SECTION);
  const allKnowledgeItems = pcItems.filter((item) => item.section === KNOWLEDGE_SECTION);
  const allFlightSectionGroups = groupFlightSections(pcItems);
  const recurrentItems = visibleCheckFormItems(allRecurrentItems, results);
  const knowledgeItems = visibleCheckFormItems(allKnowledgeItems, results);
  const flightSections = allFlightSectionGroups.map((s) => ({
    ...s,
    allItems: visibleCheckFormItems(s.items.filter((item) => !item.ipcOnly || isIpc), results),
  }));
  const title = VARIANT_LABELS[d.variant] || 'Proficiency Check';
  // Metro IPC, part 2 (the RNP part) when part 1 passed.
  const rnp = d.part1Result === 'PASS' && d.rnp ? d.rnp : null;
  const rnpHtml = rnp ? section('RNP part (second part of the IPC)', [
    ['Part 1 (simulator)', `PASSED ${d.part1Date ? formatDate(d.part1Date) : ''}`],
    ['RNP part date', rnp.date ? formatDate(rnp.date) : '—'],
    ['Flown in', rnp.flownIn === 'AIRCRAFT' ? `Aircraft ${rnp.aircraftReg || ''}` : `Other simulator ${[rnp.fstdNumber, rnp.fstdType].filter(Boolean).join(' / ')}`],
    ['Ground Component - GNSS and PBN Standards (MOS 2(k))', rnp.groundComponent === 'PASS' ? 'Satisfactory' : rnp.groundComponent === 'FAIL' ? 'Not satisfactory' : '—'],
    ['Enroute Cruise - Navigate aircraft enroute using ground and satellite navigation systems (CIR.5 121.12.22)', rnp.enrouteCruise === 'PASS' ? 'Satisfactory' : rnp.enrouteCruise === 'FAIL' ? 'Not satisfactory' : '—'],
    ['RNP examiner', `${rnp.examinerName || ''}${rnp.examinerArn ? ` (ARN ${rnp.examinerArn})` : ''}`],
    ['RNP examiner signature', rnp.examinerSig || '—'],
    ['Applicant signature (RNP part)', rnp.applicantSig || '—'],
    ['RNP comments', rnp.comments || '—'],
  ]) : '';

  const recurrentRows = recurrentItems.map((item) => ({ description: item.description, mos: item.mos, result: pcResultMark(results[item.id]) }));

  const checklistRows = [];
  if (isIpc) {
    checklistRows.push({ header: KNOWLEDGE_SECTION });
    knowledgeItems.forEach((item, i) => {
      checklistRows.push({ no: itemLetter(i), description: item.description, mos: item.mos, result: pcResultMark(results[item.id]) });
    });
  }
  flightSections.forEach((s) => {
    checklistRows.push({ header: `${s.section} (Flight Component)` });
    s.allItems.forEach((item, i) => {
      checklistRows.push({ no: itemLetter(i), description: item.description, mos: item.mos, result: pcResultMark(results[item.id]) });
    });
  });

  // Two pages by design. Page 1 is the checklists (fitted to one page whatever
  // the item text does - see .fit-page in print.js), page 2 starts on its own
  // page via the break on its wrapper, so a few spilled lines can never push
  // the second half onto a third page.
  return `
    <div class="compact fit-page">
      ${formTitleRow(title, d.applicantArn || d.arn)}
      ${refLine(isIpc ? 'IPC' : 'PC')}
      ${fieldGrid([
        ["Candidate's Name", d.name], ['Date', d.date ? formatDate(d.date) : ''],
        ['Assessor(s)', d.assessor], ['Aircraft Type', d.actype],
      ])}
      ${balancedChecklist(recurrentRows, { withItemNo: false })}
      ${balancedChecklist(checklistRows, { withItemNo: true })}
    </div>

    <div class="page-break fit-page">
    ${formTitleRow(`${title} (continued)`, d.applicantArn || d.arn)}
    ${seatCheckBox(seatCheck)}
    ${labeledRowGroup([
      {
        label: 'Test Number',
        cells: [
          { label: 'Test number', value: d.testNumber },
          { label: 'Result', value: resultBadge(check.result) },
        ],
      },
      { label: 'Applicant', cells: [{ label: 'ARN', value: d.applicantArn }, { label: 'Name', value: d.applicantName }, { label: 'Signature', value: d.applicantSig }] },
    ])}
    ${labeledRowGroup([
      {
        label: 'FSTD',
        cells: [
          { label: 'Date', value: d.date ? formatDate(d.date) : '' },
          { label: 'FSTD number', value: d.fstdNumber },
          { label: 'FSTD type', value: d.fstdType },
          { label: 'Ground time', value: d.groundTime },
          { label: 'Simulator time', value: d.simulatorTime },
        ],
      },
      { label: 'Examiner', cells: [{ label: 'ARN', value: d.examinerArn }, { label: 'Name', value: d.examinerName }, { label: 'Signature', value: d.examinerSig }] },
    ])}
    ${section("Examiner's Comments", [['Comments', d.examinerComments || '—']])}
    ${rnpHtml}
    <div style="margin: 14px 0; font-weight: 700; font-size: 13px;">OVERALL ASSESSMENT: ${resultBadge(check.result)}</div>
    ${signatureBlock([['Applicant signature', d.applicantSig], ['Examiner signature', d.examinerSig]])}
    </div>
  `;
}

// ---- Pilot Line Check (PilotLineCheck.jsx) ----
const REFRESHER_ITEM_NAME = 'Refresher training and check';

function groupBySection(items) {
  const map = new Map();
  for (const item of items) {
    const key = item.section || '—';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return [...map.entries()];
}

export function buildPilotLineCheckHtml(check, items, refresherCompetency, crewMemberName) {
  const d = check.details || {};
  const results = d.results || {};
  const seatCheck = Array.isArray(d.seatCheck) ? d.seatCheck : [];
  const allTickableItems = items.filter((i) => i.description !== REFRESHER_ITEM_NAME);
  const sections = groupBySection(visibleCheckFormItems(allTickableItems, results));
  const isCurrent = !!refresherCompetency && !refresherCompetency.na && !!refresherCompetency.dueDate && competencyStatus(refresherCompetency.dueDate) !== 'overdue';
  const rows = [{ header: 'General' }, { description: REFRESHER_ITEM_NAME, tick: isCurrent ? '✓ Current' : 'Not current' }];
  for (const [sectionName, sectionItems] of sections) {
    rows.push({ header: sectionName });
    for (const item of sectionItems) {
      const v = results[item.id];
      let tick = '';
      if (item.kind === 'text') tick = v || '';
      else if (item.kind === 'score') tick = v !== undefined ? String(v) : '';
      else tick = v === true ? '✓' : v === false ? '✗' : v === 'NA' ? 'N/A' : '';
      rows.push({ description: item.description, tick });
    }
  }
  return `
    <div class="compact">
      <h1>Line Check</h1>
      <div class="meta">${crewMemberName} · ${d.actype || 'No aircraft type'} · ${d.date ? formatDate(d.date) : ''}</div>
      ${refLine('PILOT_LINE_CHECK', check.formRevision)}
      ${tickTable(rows, { twoColumn: true })}
      ${section('Details', [
        ['Check conducted in', seatCheck.length > 0 ? seatCheck.join(', ') : '—'],
        ['Assessor', d.assessor],
        ['Assessor ARN', d.assessorArn],
        ['Comments', d.comments],
        ['Overall assessment', resultBadge(check.result)],
        ['Overall score', check.score],
      ])}
    </div>
    ${signatureBlock([['Assessor signature', d.assessorSig], ['Candidate signature', d.candidateSig]])}
  `;
}

// ---- Check to Line (CtlForm.jsx) ----
const CA_ASSESSMENT_ITEMS = [
  'Competent on all duties and procedures from sign on to sign off without any assistance',
  'Knowledge on all Rules and Regulations is up to standard',
  'Knowledge on all Emergency Procedures is up to standard',
  'Knowledge on all Emergency and Survival Equipment is up to standard',
  'Knowledge on Aviation Medicine and First Aid is up to standard',
  'Satisfactorily completed all items of the training record and discussion list; recommended for a Check to Line',
];

function ctlStatusLabel(v) {
  return v === true ? '✓' : v === false ? '✗' : v === 'SATISFACTORY' ? '✓' : v === 'UNSATISFACTORY' ? '✗' : v === 'NA' ? 'N/A' : '';
}

// `data` is the raw GET /api/ctl/:traineeId response shape: { form, items, ntsMarkers }.
export function buildCtlFormHtml(data, traineeType) {
  const isCabinAttendant = traineeType === 'CABIN_ATTENDANT';
  const form = data.form || {};
  const visibleItems = visibleCheckFormItems(data.items, form.assessmentItems || {});
  const grouped = new Map();
  if (!isCabinAttendant) {
    for (const item of visibleItems) {
      if (!grouped.has(item.section)) grouped.set(item.section, []);
      grouped.get(item.section).push(item);
    }
  }

  let body = `<h1>Check to Line Assessment</h1>`;
  body += refLine(isCabinAttendant ? 'CHECK_TO_LINE_CABIN_ATTENDANT' : 'CHECK_TO_LINE_PILOT');
  body += `<div class="meta">Completed ${form.completedAt ? formatDate(form.completedAt) : '—'} · ${form.assignedToName ? `${form.assignedToRole ? formatUserRole(form.assignedToRole) : 'Assigned to'} ${form.assignedToName}${form.assignedToArn ? ` (ARN ${form.assignedToArn})` : ''}` : 'Unassigned'}</div>`;

  if (isCabinAttendant) {
    body += section('Assessment', CA_ASSESSMENT_ITEMS.map((item) => [item, ctlStatusLabel(form.assessmentItems?.[item])]));
    body += section('Result', [['Overall result', form.overallResult], ['Comments', form.comments]]);
    if (form.overrideAt) {
      body += section('Record incomplete - overridden', [['By', `${form.overrideByName} on ${formatDate(form.overrideAt)}`], ['Reason', form.overrideReason]]);
    }
    body += signatureBlock([['Trainer / assessor signature', form.assessorSignature], ['Trainee signature', form.candidateSignature]]);
  } else {
    body += section('Sectors 1 & 2', [
      ['Route', form.sectorDetails?.sectors12?.route], ['Aircraft', form.sectorDetails?.sectors12?.aircraft],
      ['Date', form.sectorDetails?.sectors12?.date ? formatDate(form.sectorDetails.sectors12.date) : ''], ['Flight time (this flight)', form.sectorDetails?.sectors12?.thisFlight],
      ['Progressive total', form.sectorDetails?.sectors12?.progressiveTotal],
    ]);
    body += section('Sectors 3 & 4', [
      ['Route', form.sectorDetails?.sectors34?.route], ['Aircraft', form.sectorDetails?.sectors34?.aircraft],
      ['Date', form.sectorDetails?.sectors34?.date ? formatDate(form.sectorDetails.sectors34.date) : ''], ['Flight time (this flight)', form.sectorDetails?.sectors34?.thisFlight],
      ['Total LOFT', form.sectorDetails?.sectors34?.progressiveTotal],
    ]);
    for (const [category, catItems] of grouped.entries()) {
      body += section(category, catItems.map((item) => {
        const v = form.assessmentItems?.[item.id];
        return [item.description, item.kind === 'text' ? (v || '') : ctlStatusLabel(v)];
      }));
    }
    body += section('Non Technical Skill Assessment', (data.ntsMarkers || []).map((m) => [m, form.ntsScores?.[m] || '—']));
    body += section('Comments', [['Comments', form.comments]]);
    body += `<div class="disclaimer">We the undersigned, do hereby mutually agree upon and accept the comments written in this document as being a correct and honest account of the performance of the trainee in each and every check procedure carried out.</div>`;
  }

  body += section('Result', [
    ['Overall result', resultBadge(form.overallResult)],
    ...(!isCabinAttendant ? [['Overall score', form.overallScore]] : []),
  ]);
  if (!isCabinAttendant) {
    body += signatureBlock([["Assessor's signature", form.assessorSignature], ['Candidate signature', form.candidateSignature]]);
  }
  return body;
}

// ---- Captain in Training (CaptainInTrainingForm.jsx) ----
const CIT_VARIANT_LABELS = { PRELIMINARY: 'Captain in Training — Preliminary Assessment', FINAL: 'Captain in Training — Final Assessment' };

// items is this variant's admin-editable catalogue (formKey
// CAPTAIN_IN_TRAINING_PRELIMINARY/_FINAL, see check-form-items.js) - grouped
// by each item's own section, preserving the catalogue's sort_order.
// Reuses groupBySection, already defined above for Pilot Line Check.
export function buildCaptainInTrainingHtml(check, variant, items, crewMemberName) {
  const d = check.details || {};
  const answers = d.items || {};
  const label = CIT_VARIANT_LABELS[variant];
  const sections = groupBySection(items || []);
  let body = `<h1>${label}</h1><div class="meta">${crewMemberName} · ${d.date ? formatDate(d.date) : ''}</div>`;
  body += refLine(`CAPTAIN_IN_TRAINING_${variant}`);
  for (const [sectionName, sectionItems] of sections) {
    body += section(sectionName, sectionItems.map((item) => {
      const v = answers[item.id] || {};
      const mark = item.kind === 'satisfactory' ? (v.satisfactory === true ? 'Satisfactory' : v.satisfactory === false ? 'Unsatisfactory' : '')
        : item.kind === 'yesno' ? (v.observation === true ? 'Yes' : v.observation === false ? 'No' : '')
          : `${v.observation || ''}${v.minStandard !== undefined ? ` (Min standard: ${v.minStandard ? 'Yes' : 'No'})` : ''}`;
      return [item.description, `${mark}${v.comments ? ` — ${v.comments}` : ''}`];
    }));
  }
  body += section('Overall Assessment', [
    ['Final Recommendation', d.recommendation || ''],
    ['Assessor Comments', d.assessorComments || ''],
    ['Overall assessment', resultBadge(check.result)],
  ]);
  body += signatureBlock([['Assessor signature', d.assessorSig], ['Candidate signature', d.candidateSig]]);
  return body;
}

// ---- Initial Take-Off & Landing Assessment (LandingAssessmentForm.jsx) ----
const OBSERVATION_COUNT = 4;
const DEMONSTRATION_COUNT = 6;
function padded(list, count) {
  const arr = Array.isArray(list) ? list : [];
  return Array.from({ length: count }, (_, i) => arr[i] || {});
}

// `form` is the raw GET /api/landing-assessment/:traineeId response's `.form`.
export function buildLandingAssessmentHtml(form) {
  let body = '<h1>Initial Take-Off & Landing Assessment</h1>';
  body += refLine('LANDING_ASSESSMENT');
  body += `<div class="meta">Completed ${form.completedAt ? formatDate(form.completedAt) : '—'} · ${form.assignedToName ? `${form.assignedToRole ? formatUserRole(form.assignedToRole) : 'Assigned to'} ${form.assignedToName}${form.assignedToArn ? ` (ARN ${form.assignedToArn})` : ''}` : 'Unassigned'}</div>`;
  padded(form.observationSectors, OBSERVATION_COUNT).forEach((s, i) => {
    body += section(`Observation - Sector ${i + 1}`, [['Date', s.date ? formatDate(s.date) : ''], ['Route', s.route]]);
  });
  padded(form.demonstrationSectors, DEMONSTRATION_COUNT).forEach((s, i) => {
    body += section(`Demonstration - Flight ${i + 1}`, [
      ['Date', s.date ? formatDate(s.date) : ''], ['Airport', s.airport], ['Rwy', s.rwy], ['Wind', s.wind],
      ['Take-Off', s.takeOff === 'X' ? 'Take over required' : s.takeOff === 'S' ? 'Satisfactory' : ''],
      ['Land', s.land === 'X' ? 'Take over required' : s.land === 'S' ? 'Satisfactory' : ''],
      ['Competent', s.competent === 'YES' ? 'Yes' : s.competent === 'NO' ? 'No' : ''],
    ]);
  });
  body += section('Comments / Observations', [['Comments', form.comments]]);
  body += section('Release', [
    ['Exempt', form.exempt ? 'Yes' : 'No'],
    ['HOTC/HOFO signature', form.hotcHofoSignature],
    ['Release date', form.releaseDate],
  ]);
  body += signatureBlock([['Sign to release Candidate to normal LOFT (Check Captain)', form.releaseSignature]]);
  return body;
}

// ---- Upgrade Record (UpgradeRecordForm.jsx) ----
const UPGRADE_FLIGHT_STAGES = [
  { key: 'OBSERVATION', label: 'Observation' },
  { key: 'TRAINING', label: 'Training' },
];
const TRAINING_CAPTAIN_RECOMMENDATION_TEXT = [
  'Following satisfactory completion of the required supervised line training sectors with a Check Captain, the candidate may be approved as a Training Captain. This approval is conditional and does not permit the conduct of LOFT or other training duties in an unsupervised capacity.',
  "I certify that the above-named candidate has satisfactorily completed the required supervised line training sectors in accordance with company requirements. I further confirm that the candidate has demonstrated a satisfactory standard of knowledge, instructional technique, and operational competency appropriate to the role of Training Captain. I recommend the candidate for a Flight Examiner observation during LOFT sectors for the purpose of final assessment and authorisation to conduct LOFT and other training duties in an unsupervised capacity.",
];

function upgradeTickTableRows(allItems, savedItems) {
  const rows = [];
  let lastSection = null;
  for (const item of visibleCheckFormItems(allItems, savedItems)) {
    if (item.section && item.section !== lastSection) rows.push({ header: item.section });
    lastSection = item.section || lastSection;
    rows.push({ description: item.description, tick: savedItems[item.id]?.tick ? '✓' : '' });
  }
  return rows;
}

// Cabin attendant Training/Check Cabin Attendant candidates don't fly a
// route or log airborne time the way a pilot's flight log does, so Route/
// Method/Airborne time/Topic are skipped entirely for those two variants -
// mirrors UpgradeRecordForm.jsx's own FlightRow, which hides the same
// fields on-screen for the same reason.
function upgradeFlightSection(f, i, stage, isCabinAttendant) {
  let extra = '';
  if (!isCabinAttendant && f.topic) extra += `<div style="padding:6px 10px 0;font-size:11px;"><b>Topic:</b> ${f.topic}</div>`;
  if (f.comments) extra += `<div style="padding:6px 10px 0;font-size:11px;"><b>Comments:</b> ${f.comments}</div>`;
  if (stage.key === 'TRAINING' && f.areasOfImprovement) extra += `<div style="padding:6px 10px 0;font-size:11px;"><b>Areas of improvement:</b> ${f.areasOfImprovement}</div>`;
  if (stage.key === 'TRAINING' && f.nextSortie) extra += `<div style="padding:6px 10px 6px;font-size:11px;"><b>Next sortie:</b> ${f.nextSortie}</div>`;
  const fields = isCabinAttendant
    ? [['Trainer', f.trainerName || '']]
    : [['Trainer', f.trainerName || ''], ['Route', f.route], ['Method', f.method === 'AIRCRAFT' ? 'Aircraft' : f.method === 'SIMULATOR' ? 'Simulator' : ''], ['Airborne time', f.airborneTime]];
  return `<div class="form-section">
    <h2>Flight ${i + 1}${f.date ? ` — ${formatDate(f.date)}` : ''}</h2>
    ${fieldGrid(fields)}
    ${extra}
  </div>`;
}

// context: { label, crewMemberName, fleet (formatted string, already resolved), variant, allBriefingItems, allSimulatorItems, personnelCheck }
export function buildUpgradeRecordHtml(check, context) {
  const { label, crewMemberName, fleetLabel, variant, allBriefingItems, allSimulatorItems, personnelCheck } = context;
  const d = check.details || {};
  const items = d.briefingItems || {};
  let body = formTitleRow(label);
  body += refLine(`UPGRADE_${variant}`);
  body += fieldGrid([
    ['Candidate', crewMemberName],
    ['Aircraft Type', fleetLabel || ''],
    ['Date', d.date ? formatDate(d.date) : ''],
    ['Mentor', check.assignedToName ? `${check.assignedToRole ? formatUserRole(check.assignedToRole) : ''} ${check.assignedToName}`.trim() : ''],
  ]);
  body += tickTable(upgradeTickTableRows(allBriefingItems, items));
  if (d.briefingComments) body += `<div style="padding:6px 10px;font-size:11px;"><b>Comments:</b> ${d.briefingComments}</div>`;

  if (variant === 'TRAINING_CAPTAIN') {
    const simItems = d.simulatorItems || {};
    body += `<div class="page-break"></div>`;
    body += formTitleRow(`${label} (continued) — Simulator Training`);
    body += fieldGrid([['Examiner', d.simulatorExaminerName || '']]);
    body += tickTable(upgradeTickTableRows(allSimulatorItems || [], simItems));
    if (d.simulatorOtherTraining) body += `<div style="padding:6px 10px;font-size:11px;"><b>Optional simulator training:</b> ${d.simulatorOtherTraining}</div>`;
    body += signatureBlock([['Examiner signature', d.simulatorExaminerSig]]);
  }

  for (const stage of UPGRADE_FLIGHT_STAGES) {
    const rows = (d.flights || []).filter((f) => f.stage === stage.key);
    if (rows.length === 0) continue;
    body += `<div class="page-break"></div>`;
    body += formTitleRow(`${label} (continued) — ${stage.label}`);
    body += rows.map((f, i) => upgradeFlightSection(f, i, stage, variant === 'TRAINING_CABIN_ATTENDANT' || variant === 'CHECK_CABIN_ATTENDANT')).join('');
    if (stage.key === 'TRAINING' && variant === 'TRAINING_CAPTAIN' && rows.length >= 2) {
      body += `<div class="disclaimer">${TRAINING_CAPTAIN_RECOMMENDATION_TEXT[0]}</div>`;
      body += `<div style="padding:6px 10px;font-size:11px;">${TRAINING_CAPTAIN_RECOMMENDATION_TEXT[1]}</div>`;
      body += signatureBlock([['Mentor signature (Training Captain recommendation)', d.trainingRecommendationSig]]);
    }
  }

  if (d.personnelCheckId && personnelCheck) {
    body += `<div class="page-break"></div>`;
    body += formTitleRow(`${label} (continued) — Personnel (Air) Competency Check`);
    body += fieldGrid([
      ['Training / Check Type', personnelCheck.trainingCheckType || ''],
      ['Date', personnelCheck.checkDate ? formatDate(personnelCheck.checkDate) : ''],
      ['Assessor', personnelCheck.assessorName || ''],
      ['Status', personnelCheck.completedAt ? `Completed ${formatDate(personnelCheck.completedAt)}` : 'In progress'],
    ]);
    if (personnelCheck.comments) body += `<div style="padding:6px 10px;font-size:11px;"><b>Comments:</b> ${personnelCheck.comments}</div>`;
    if (personnelCheck.recommendations) body += `<div style="padding:6px 10px;font-size:11px;"><b>Recommendations:</b> ${personnelCheck.recommendations}</div>`;
    body += signatureBlock([['Personnel Competency Check assessor', personnelCheck.certifiedSignature]]);
  }

  body += `<div class="page-break"></div>`;
  body += formTitleRow(`${label} (continued) — Recommendation`);
  body += labeledRowGroup([
    { label: 'Recommendation', cells: [{ label: 'Final Recommendation', value: d.recommendation || '' }, { label: 'Overall assessment', value: resultBadge(check.result) }] },
  ]);
  if (d.assessorComments) body += `<div style="padding:6px 10px;font-size:11px;"><b>Assessor Comments:</b> ${d.assessorComments}</div>`;
  body += signatureBlock([['Assessor signature', d.assessorSig], ['Candidate signature', d.candidateSig]]);
  return body;
}

// ---- Ground Instructor Competency Check (GroundInstructorCheckForm.jsx) ----
export function buildGroundInstructorCheckHtml(check, items, userName) {
  let body = '<h1>Flight Standards Personnel (Ground) Competency Check</h1>';
  body += refLine('GROUND_INSTRUCTOR_COMPETENCY');
  body += `<div class="meta">Applicant (Instructor): ${userName} · Completed ${check.completedAt ? formatDate(check.completedAt) : '—'}</div>`;
  body += section('Details', [
    ['Course Title', check.courseTitle],
    ['Date of Observation', check.dateOfObservation ? formatDate(check.dateOfObservation) : ''],
    ['Name of Assessor', check.assessorName],
  ]);
  body += section('Items', visibleCheckFormItems(items, check.items).map((item) => [
    item.description,
    check.items?.[item.id] === true ? 'Yes' : check.items?.[item.id] === false ? 'No' : '',
  ]));
  body += signatureBlock([
    [`Assessor${check.assessorPrintedName ? ` - ${check.assessorPrintedName}` : ''}`, check.assessorSignature],
    [`Instructor${check.instructorPrintedName ? ` - ${check.instructorPrintedName}` : ''}`, check.instructorSignature],
  ]);
  return body;
}

// ---- Personnel (Air) Competency Check (PersonnelCompetencyCheckForm.jsx) ----
export const SECTION_LABELS = {
  TRAINING_PILOT: '2a — Training Pilot',
  CHECK_PILOT: '2b — Check Pilot',
  TRAINING_CABIN_CREW: '3a — Training Cabin Crew',
  CHECK_CABIN_CREW: '3b — Check Cabin Crew',
};
const PAC_SECTION_PRIORITY = { PREFLIGHT: 0, DEBRIEF: 2 };
function pacRelevantItems(items, candidateSection) {
  return items
    .filter((i) => i.section === 'PREFLIGHT' || i.section === candidateSection || i.section === 'DEBRIEF')
    .sort((a, b) => (PAC_SECTION_PRIORITY[a.section] ?? 1) - (PAC_SECTION_PRIORITY[b.section] ?? 1) || a.sortOrder - b.sortOrder);
}
function pacExpiryDate(checkDate) {
  if (!checkDate) return null;
  const d = new Date(checkDate);
  d.setMonth(d.getMonth() + 24);
  return d.toISOString().slice(0, 10);
}

export function buildPersonnelCompetencyCheckHtml(check, items, userName) {
  const relevant = visibleCheckFormItems(pacRelevantItems(items, check.candidateSection), check.items);
  const preflight = relevant.filter((i) => i.section === 'PREFLIGHT');
  const subsection = relevant.filter((i) => i.section === check.candidateSection);
  const debrief = relevant.filter((i) => i.section === 'DEBRIEF');
  const rowFor = (item) => [item.description, check.items?.[item.id] || ''];

  let body = '<h1>Flight Standards Personnel (Air) Competency Check</h1>';
  body += refLine('PERSONNEL_AIR_COMPETENCY');
  body += `<div class="meta">Candidate: ${userName} · ${SECTION_LABELS[check.candidateSection] || ''} · Completed ${check.completedAt ? formatDate(check.completedAt) : '—'}</div>`;
  body += section('Details', [
    ['Training / Check Type', check.trainingCheckType],
    ['Date', check.checkDate ? formatDate(check.checkDate) : ''],
    ['Assessor', check.assessorName],
    ['Expiry (24m)', check.checkDate ? formatDate(pacExpiryDate(check.checkDate)) : ''],
    ['Aircraft Type', check.aircraftType],
  ]);
  body += section('Section 1 — Preflight Examination', preflight.map(rowFor));
  body += section(SECTION_LABELS[check.candidateSection] || 'Section', subsection.map(rowFor));
  body += section('Section 4 — Debrief', debrief.map(rowFor));
  body += section('Comments', [['Comments', check.comments], ['Recommendations', check.recommendations]]);
  body += `<div style="font-size:12px;font-style:italic;margin:0.75rem 0;">I certify that the purpose of this assessment as specified in E.6.16 has been achieved.</div>`;
  body += signatureBlock([['Assessor', check.certifiedSignature]]);
  return body;
}

// Typed comments go into the printed page as text, never as markup.
function escapeText(value) {
  return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---- Cabin attendant Required Flights and Discussion List ----
// `record` is GET /api/ca-training/trainee/:id.
export function buildCaRecordHtml(record, name) {
  const resultLabel = { SATISFACTORY: '✓', UNSATISFACTORY: '✗', NA: 'N/A' };
  const required = !record.requiredFlights.length ? '' : `
    <h2>Required Flights</h2>
    <table><thead><tr><th>Flight</th><th>Date / Initials</th></tr></thead><tbody>
    ${record.requiredFlights.map((r) => `<tr><td>${r.label}</td><td>${r.entries.map((e) => `${formatDate(e.date)} ${e.byName || ''}`).join('<br/>')}</td></tr>`).join('')}
    </tbody></table>`;
  return `
    <h1>Cabin Attendant Line Training Record</h1>
    <div class="meta">${name} · ${record.completedFlights} of ${record.minFlights} flights completed</div>
    ${required}
    <h2>Discussion List</h2>
    <table><thead><tr><th>Discussion</th><th>Complete</th><th>Date / Initials</th><th>Comment</th></tr></thead><tbody>
    ${record.discussion.map((d) => `<tr><td>${d.description}${d.notes ? `<br/>${d.notes.split('\n').join(', ')}` : ''}</td><td>${resultLabel[d.result] || ''}</td><td>${d.completedAt ? `${formatDate(d.completedAt)} ${d.signedOffByName || ''}` : ''}</td><td>${escapeText(d.comment)}</td></tr>`).join('')}
    </tbody></table>`;
}

// ---- LOFT flight record (ArchivedFlights.jsx) ----
export function buildLoftFlightHtml(f) {
  const isCa = f.traineeType === 'CABIN_ATTENDANT';
  const sector = f.sectorDetails || {};
  // The duty sheet as flown: each heading with what it covers, ticked or not,
  // and its comment.
  const sheet = isCa ? f.caSheet : null;
  const fleet = sheet?.fleet || f.traineeFleet;
  const layout = sheet ? caSheetFor(fleet, { loftNo: sheet.loftNo, aircraft: sector.aircraft }) : null;
  const dutyTable = !layout ? '' : `
    <h2>${layout.title} - Flight ${sheet.loftNo || ''}${sheet.period ? ` (${sheet.period})` : ''}</h2>
    <table><thead><tr><th>Required tasks</th><th>Completed</th><th>Comment</th></tr></thead><tbody>
    ${layout.rows.map((r) => `<tr><td><strong>${r.label}</strong>${r.tasks.length ? `<br/>${r.tasks.join(', ')}` : ''}</td><td>${sheet.ticks?.[r.key] ? '✓' : ''}</td><td>${escapeText(sheet.comments?.[r.key])}</td></tr>`).join('')}
    </tbody></table>`;
  const required = DASH8_REQUIRED_ON_FLIGHT.filter(([key]) => sheet?.required?.[key]).map(([, label]) => label).join(', ');
  return `
    <h1>LOFT Flight Record</h1>
    <div class="meta">${f.firstName} ${f.lastName} · ${formatDate(f.date)}${!isCa ? ` · ${Number(f.hours)}h` : ''}</div>
    ${formLine('LOFT_FLIGHT_RECORD')}
    ${section('Flight details', isCa
      ? [['LOFT #', sheet?.loftNo], ['Position', sector.position], ['Aircraft', [sector.aircraft, sector.rego].filter(Boolean).join(' ')], ['Destination', sector.destination], ['In-Flight Trainer', f.trainingCaptainName], ...(required ? [['Required flights covered', required]] : [])]
      : [['Route', sector.route], ['Approaches flown', (sector.approaches || []).map((a) => a.type).filter(Boolean).join(', ') || '—']])}
    ${dutyTable}
    ${section('Debrief', isCa
      ? [['Other completed tasks', f.otherCompletedTasks], ['Development required', f.debriefComments], ['Homework', f.nextSortieNotes]]
      : [['Flight comments', f.debriefComments], ['LOFT performance rating', f.loftPerformanceRating], ['Next Flight', f.nextSortieNotes]])}
    ${section('Sign-off', [
      [f.trainingCaptainRole ? formatUserRole(f.trainingCaptainRole) : 'Trainer', f.trainingCaptainName],
      ['Acknowledged by trainee', f.acknowledgedByTrainee ? `Yes${f.acknowledgedAt ? ` (${formatDate(f.acknowledgedAt)})` : ''}` : 'No'],
    ])}
    <div class="disclaimer">We, the undersigned, do hereby mutually agree upon and accept the comment written in this document as being a correct and honest account of the performance of the Applicant in each and every procedure carried out.</div>
    ${signatureBlock([['Assessor signature', f.assessorSignature], ['Candidate signature', f.candidateSignature]])}
  `;
}

// ---- Crew file "homepage" summary (new - see CrewDetail.jsx printCrewFile) ----
// Mirrors CrewDetail.jsx's ExpiryTab: the recurrent-check currency snapshot
// (EP/IPC/PC/Line Check) plus the ad-hoc competency list (Medical etc,
// GET /api/crew/:id/competencies) - a plain print-styled readout of the same
// data, not the interactive DueBadge/CompetencyRow components.
const CURRENCY_STATUS_LABELS = {
  ok: 'Current', important: 'Important', due_soon: 'Due Soon', approaching: 'Approaching',
  overdue: 'Overdue', not_completed: 'Not yet completed', in_training: 'In training',
};

// Mirrors DueBadge.jsx's IN_TRAINING_TEXT - distinguishes why an item reads
// "in_training" (see crew.js's trainingGateReason) rather than always
// assuming ground school is the reason.
const IN_TRAINING_TEXT = {
  ground_school: 'Ground school not yet complete',
  in_loft: 'Not yet due - still completing LOFT training',
  new_hire_grace: 'Not yet due - new hire grace period',
};

// member.currency.X is already status-computed server-side (see
// backend/src/routes/crew.js withCurrency, and DueBadge.jsx which reads
// info.status directly) - grace periods, new-hire suppression and the
// "in_training" ground-school gate all live there, so this must read that
// field rather than re-deriving a status from the due date alone.
function currencyLabel(info) {
  if (!info) return '';
  if (!info.dueDate) return info.status === 'in_training' ? (IN_TRAINING_TEXT[info.trainingGate] || 'Ground school not yet complete') : 'Not yet current';
  return `${CURRENCY_STATUS_LABELS[info.status] || info.status}${info.dueDate ? ` (due ${formatDate(info.dueDate)})` : ''}`;
}

// The ad-hoc competency list (Medical etc, from GET /api/crew/:id/competencies)
// has no server-computed status field of its own - CrewDetail.jsx classifies
// these client-side from the plain due date via competencyStatus, so this
// mirrors that rather than currencyLabel above.
function competencyLabel(c) {
  if (c.na) return 'Not applicable';
  const status = competencyStatus(c.dueDate);
  return `${CURRENCY_STATUS_LABELS[status] || status}${c.dueDate ? ` (due ${formatDate(c.dueDate)})` : ''}`;
}

// A linked FS Staff member's own competencies (Ground Instructor Competency
// Check, Flight Standards Personnel Competency Check) with both dates - see
// GET /api/users/competency-export.
function staffCompetencyLabel(s) {
  const status = CURRENCY_STATUS_LABELS[s.status] || s.status;
  if (!s.completedDate) return status;
  return `${status} (completed ${formatDate(s.completedDate)}, due ${s.dueDate ? formatDate(s.dueDate) : '—'})`;
}

export function buildCrewFileSummary(member, competencies, staffCompetencies = []) {
  const isPilot = member.type === 'PILOT';
  const currencyRows = [
    ['Emergency Procedures', currencyLabel(member.currency?.emergencyProcedures)],
    ...(isPilot ? [['IPC', currencyLabel(member.currency?.ipc)]] : []),
    ...(isPilot ? [['Proficiency Check', currencyLabel(member.currency?.proficiencyCheck)]] : []),
    ...(isPilot
      ? [['Line Check', currencyLabel(member.currency?.lineCheck)]]
      : [
        ['Cabin Attendant Dash 8 Line Check', currencyLabel(member.currency?.lineCheckDash8)],
        ...(member.currency?.lineCheckFokker100 ? [['Cabin Attendant F100 Line Check', currencyLabel(member.currency.lineCheckFokker100)]] : []),
      ]),
  ];
  const competencyRows = competencies.map((c) => [c.name, competencyLabel(c)]);
  return `
    <h1>Personnel File</h1>
    <div class="meta">${member.name} · ${member.type === 'PILOT' ? 'Pilot' : 'Cabin Attendant'} · ARN ${member.arn || '—'}</div>
    ${section('Recurrent check currency', currencyRows)}
    ${section('Competencies', competencyRows)}
    ${staffCompetencies.length ? section('FS Staff competencies', staffCompetencies.map((s) => [s.item, staffCompetencyLabel(s)])) : ''}
  `;
}

// Currency Overview's own print (CurrencyOverview.jsx) - a roster-wide
// snapshot grouped into the bands that matter for an at-a-glance audit:
// Overdue (folding in "not yet completed" - both need action right now),
// then the three graduated advance-warning bands closest-deadline-first
// (Important/Due Soon/Approaching), then Current. "In training" rows are
// left out entirely - they're deliberately suppressed/non-urgent on screen
// too, so they'd just be noise here. Takes whatever rows the screen is
// currently showing (respects the fleet/status/rostered filters already
// applied there), rather than always dumping the entire roster regardless
// of what the admin was actually looking at.
function currencyReportRow(r) {
  const notes = r.overdueReason || (r.issued ? 'Check Form Issued' : '') || (r.plannedDate ? `${r.rostered ? 'Rostered' : 'Planned'} ${formatDate(r.plannedDate)}` : '') || (r.inLoft ? 'In LOFT' : '') || (r.isStaff ? r.note : '');
  return `<tr><td>${r.name}</td><td>${r.fleet}</td><td>${r.item}</td><td>${r.completedDate ? formatDate(r.completedDate) : '—'}</td><td>${r.dueDate ? formatDate(r.dueDate) : '—'}</td><td>${notes}</td></tr>`;
}

function currencyReportSection(title, rows) {
  if (rows.length === 0) return '';
  return `
    <div class="form-section">
      <h2>${title} (${rows.length})</h2>
      <table>
        <tr><th>Name</th><th>Fleet</th><th>Item</th><th>Completed</th><th>Due date</th><th>Notes</th></tr>
        ${rows.map(currencyReportRow).join('')}
      </table>
    </div>`;
}

// ---- Additional Training (SpecialistTrainingItems.jsx) ----
// Free-form training records with no dedicated form of their own - one
// section per item (name/completed date/notes), photos inlined as images
// (already base64 data URIs, same as everywhere else photos appear in this
// app) rather than just named/listed, since a scanned certificate *is* the
// record here.
export function buildSpecialistTrainingHtml(item) {
  const photos = item.photos || [];
  const photosHtml = photos.length > 0
    ? `<div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:8px;">${photos.map((p) => `
        <div style="width:160px;">
          <img src="${p.data}" alt="${p.name}" style="width:100%;border:1px solid #d7dbe0;border-radius:3px;display:block;" />
          <div style="font-size:9.5px;color:#555;margin-top:2px;word-break:break-word;">${p.name}</div>
        </div>`).join('')}</div>`
    : '';
  return `
    <h1>Additional Training</h1>
    <div class="meta">${item.name}${item.completedDate ? ` · Completed ${formatDate(item.completedDate)}` : ' · No completed date on file'}</div>
    ${section('Details', [['Notes', item.notes]])}
    ${photosHtml}
  `;
}

export function buildCurrencyOverviewHtml(rows) {
  const overdue = rows.filter((r) => r.status === 'overdue' || r.status === 'not_completed');
  const important = rows.filter((r) => r.status === 'important');
  const dueSoon = rows.filter((r) => r.status === 'due_soon');
  const approaching = rows.filter((r) => r.status === 'approaching');
  const current = rows.filter((r) => r.status === 'ok');
  return `
    <div class="compact">
      <h1>Currency Overview</h1>
      <div class="meta">${rows.length} item${rows.length === 1 ? '' : 's'} · ${overdue.length} overdue, ${important.length} important, ${dueSoon.length} due soon, ${approaching.length} approaching, ${current.length} current</div>
      ${currencyReportSection('Overdue / Not Yet Completed', overdue)}
      ${currencyReportSection('Important', important)}
      ${currencyReportSection('Due Soon', dueSoon)}
      ${currencyReportSection('Approaching', approaching)}
      ${currencyReportSection('Current', current)}
    </div>
  `;
}
