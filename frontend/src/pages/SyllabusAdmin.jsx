import { AutoTextarea } from '../components/AutoTextarea';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { TabBar } from '../components/TabBar';
import { SyllabusPicker } from '../components/SyllabusPicker';
import { ReferenceDocIcon } from '../components/ReferenceDocIcon';
import { CONTINUOUS_IMPROVEMENT_ROLES, UPGRADE_VARIANTS } from '../lib/roles';
import { formatFleet, formatUserRole } from '../lib/format';
import { setReferenceDocLocal } from '../lib/referenceDocs';

const FLEETS = ['DASH_8', 'FOKKER_100', 'METRO_23', 'CA_DASH_8', 'CA_FOKKER_100'];
const ROLE_SCOPES = ['BOTH', 'CAPTAIN_ONLY', 'FO_ONLY'];
const SECTIONS = ['SYLLABUS', 'DISCUSSION'];

// Pilot and cabin attendant ground school are entirely separate training
// programmes - a category name matching between them (e.g. both happening
// to use "Course") is coincidence, not a real comparable subject, so
// suggestions/grouping must never cross this line. Fleets within the same
// group (Dash 8/Fokker 100/Metro for pilots) can genuinely share a
// category, since that's the same kind of training on a different type.
const CA_FLEETS = ['CA_DASH_8', 'CA_FOKKER_100'];
const PILOT_FLEETS = ['DASH_8', 'FOKKER_100', 'METRO_23'];
function fleetGroup(fleet) {
  return CA_FLEETS.includes(fleet) ? 'CA' : 'PILOT';
}

// fleets is always an array in form state (see emptyGroundSchoolForm's
// comment below for why) - "All pilot fleets"/"All cabin crew fleets"
// just set it to PILOT_FLEETS/CA_FLEETS in one click instead of ticking
// each box.
const emptyForm = () => ({ fleets: ['DASH_8'], roleScope: 'BOTH', phase: 1, category: '', section: 'SYLLABUS', description: '', notes: '', required: true });

// fleets is always an array in form state - when creating, every fleet
// ticked gets its own item (one POST per fleet, see handleSubmit); when
// editing an existing item, it's just a single-element array since one
// row can only ever belong to one fleet.
const emptyGroundSchoolForm = () => ({ fleets: ['DASH_8'], category: '', description: '', notes: '', required: true });

// Named alternate syllabi (e.g. "Direct Entry Captain" on the Metro) - a
// wholly separate Ground School/LOFT Package/Check Forms/Competencies set
// for a specific entry pathway, distinct from the fleet's standard one
// (which isn't a row here at all - see syllabi.js). Created here, then
// picked from the Ground School/LOFT Package/Check Forms/Competencies
// tabs' own syllabus selector when adding items, and from Trainees.jsx/
// crew creation when assigning someone to it instead of the standard path.
function SyllabiSection() {
  const { user } = useAuth();
  const isCaManager = user.role === 'CA_MANAGER';
  const fleetOptions = isCaManager ? CA_FLEETS : FLEETS;
  const [fleet, setFleet] = useState(fleetOptions[0]);
  const [syllabi, setSyllabi] = useState([]);
  const [name, setName] = useState('');
  const [copyStandard, setCopyStandard] = useState(false);
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState(null);

  function load() {
    api.get(`/api/syllabi?fleet=${fleet}&includeArchived=true`).then(setSyllabi).catch((e) => setError(e.message));
  }
  useEffect(load, [fleet]);

  async function create(e) {
    e.preventDefault();
    if (!name.trim()) return;
    setError(null);
    setNotice(null);
    try {
      const { name: created, copied } = await api.post('/api/syllabi', { name: name.trim(), fleet, copyStandard });
      if (copied) {
        setNotice(copied.loft + copied.discussion === 0
          ? `"${created}" created. The standard ${formatFleet(fleet)} LOFT Package has no items, so nothing was copied.`
          : `"${created}" created with ${copied.loft} LOFT Package and ${copied.discussion} Line Training Discussion items. To edit or remove them, open the LOFT Package tab and pick this syllabus.`);
      }
      setName('');
      setCopyStandard(false);
      load();
    } catch (err) { setError(err.message); }
  }

  async function toggleArchive(s) {
    setError(null);
    try { await api.patch(`/api/syllabi/${s.id}`, { archived: !s.archived }); load(); }
    catch (err) { setError(err.message); }
  }

  return (
    <div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
        A named syllabus (e.g. "Direct Entry Captain") gets its own Ground School, LOFT Package, Check Forms and Competencies, separate from the fleet's standard curriculum - pick it from the syllabus selector on each of those tabs, and assign a trainee/crew member to it when creating them.
      </div>
      <div className="field">
        <label>Fleet</label>
        <select value={fleet} onChange={(e) => { setFleet(e.target.value); setNotice(null); }}>
          {fleetOptions.map((f) => <option key={f} value={f}>{formatFleet(f)}</option>)}
        </select>
      </div>
      <form className="card" onSubmit={create}>
        <div className="field"><label>New syllabus name</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Direct Entry Captain" required /></div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, fontSize: 13, textTransform: 'none' }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={copyStandard} onChange={(e) => setCopyStandard(e.target.checked)} />
          Copy the standard {formatFleet(fleet)} LOFT Package and Line Training Discussion items
        </label>
        <button type="submit" className="primary">Create</button>
      </form>
      {notice && <div className="card" style={{ fontSize: 13 }}>{notice}</div>}
      {error && <div className="error-text">{error}</div>}
      {syllabi.length === 0 && <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No named syllabi for {formatFleet(fleet)} yet - everyone on this fleet uses the standard curriculum.</div>}
      {syllabi.map((s) => (
        <div key={s.id} className="card row" style={{ cursor: 'default' }}>
          <div style={{ flex: 1, opacity: s.archived ? 0.6 : 1 }}>{s.name}{s.archived ? ' (archived)' : ''}</div>
          <button onClick={() => toggleArchive(s)}>{s.archived ? 'Unarchive' : 'Archive'}</button>
        </div>
      ))}
    </div>
  );
}

function GroundSchoolAdminSection() {
  const { user } = useAuth();
  // Cabin Attendant Manager can edit ground school here too, but only cabin
  // attendant fleets - the backend enforces this too (see ground-school.js
  // forbiddenFleetForCaManager), this just keeps the picker from offering a
  // choice that would just get rejected.
  const isCaManager = user.role === 'CA_MANAGER';
  const fleetOptions = isCaManager ? CA_FLEETS : FLEETS;
  const [items, setItems] = useState([]);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(emptyGroundSchoolForm());
  const [expandedFleet, setExpandedFleet] = useState(null);
  // Whether the Category field is showing a free-text box (for a brand new
  // category, or the very first item in an empty fleet/syllabus bucket,
  // which otherwise has no existing category to offer at all) rather than
  // a dropdown of ones already in use - see categories below.
  const [addingCategory, setAddingCategory] = useState(false);
  // Standard (viewSyllabusId null) shows every fleet's standard items
  // together, same as before named syllabi existed - picking a named one
  // (always single-fleet, see syllabi.js) narrows the whole section to
  // just that syllabus's own Ground School bucket instead.
  const [viewFleet, setViewFleet] = useState(fleetOptions[0]);
  const [viewSyllabusId, setViewSyllabusId] = useState(null);

  function load() {
    api.get(`/api/ground-school/items?syllabusId=${viewSyllabusId || ''}`).then(setItems).catch((e) => setError(e.message));
  }
  useEffect(load, [viewSyllabusId]);

  function openCreateForm() {
    setEditingId(null);
    setForm({ ...emptyGroundSchoolForm(), fleets: [viewSyllabusId ? viewFleet : fleetOptions[0]] });
    setAddingCategory(false);
    setShowForm((v) => !v);
  }

  function openEditForm(item) {
    setEditingId(item.id);
    setForm({ fleets: [item.fleet], category: item.category, description: item.description, notes: item.notes || '', required: item.required });
    setAddingCategory(false);
    setShowForm(true);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const { fleets, ...rest } = form;
    if (fleets.length === 0) { setError('Pick at least one fleet'); return; }
    try {
      let anyPending = false;
      if (editingId) {
        const res = await api.patch(`/api/ground-school/items/${editingId}`, { ...rest, fleet: fleets[0], syllabusId: viewSyllabusId });
        anyPending = !!res?.pending;
      } else {
        // One item per fleet ticked, so the same course/exam can be added
        // for several fleets at once instead of repeating this form -
        // only possible for Standard, since a named syllabus is always
        // single-fleet (openCreateForm locks fleets to just viewFleet then).
        for (const fleet of fleets) {
          const res = await api.post('/api/ground-school/items', { ...rest, fleet, syllabusId: viewSyllabusId });
          if (res?.pending) anyPending = true;
        }
      }
      setShowForm(false);
      setEditingId(null);
      setForm(emptyGroundSchoolForm());
      load();
      if (anyPending) setNotice('Submitted for HOTC approval - this will appear once approved.');
    } catch (err) { setError(err.message); }
  }

  async function remove(item) {
    if (!window.confirm(`Permanently delete "${item.description}"? Any trainee's progress against it will be deleted too. This cannot be undone.`)) return;
    setError(null);
    setNotice(null);
    try {
      const res = await api.delete(`/api/ground-school/items/${item.id}`);
      load();
      if (res?.pending) setNotice('Deletion submitted for HOTC approval.');
    } catch (err) { setError(err.message); }
  }

  const byFleet = items.reduce((acc, item) => {
    (acc[item.fleet] ||= []).push(item);
    return acc;
  }, {});
  // Category suggestions never cross the pilot/cabin attendant line - only
  // fleets in the same group as whatever's currently selected contribute.
  const currentGroup = form.fleets[0] ? fleetGroup(form.fleets[0]) : null;
  const categories = [...new Set(
    items.filter((item) => fleetGroup(item.fleet) === currentGroup).map((item) => item.category),
  )].sort();

  // Ticking a fleet from the other group (pilot vs CA) replaces the
  // selection rather than adding to it - one item creation never spans
  // both, since they're not comparable training programmes.
  function toggleFleet(f, checked) {
    if (checked && form.fleets.length > 0 && fleetGroup(f) !== fleetGroup(form.fleets[0])) {
      setForm({ ...form, fleets: [f], category: '' });
      return;
    }
    const fleets = checked ? [...form.fleets, f] : form.fleets.filter((x) => x !== f);
    setForm({ ...form, fleets, category: fleets.length === 0 ? '' : form.category });
  }

  return (
    <div style={{ marginTop: '2rem' }}>
      <div className="grid2">
        <div className="field">
          <label>Fleet (which syllabus list to browse)</label>
          <select value={viewFleet} onChange={(e) => { setViewFleet(e.target.value); setViewSyllabusId(null); }}>
            {fleetOptions.map((f) => <option key={f} value={f}>{formatFleet(f)}</option>)}
          </select>
        </div>
        <SyllabusPicker fleet={viewFleet} value={viewSyllabusId} onChange={setViewSyllabusId} />
      </div>

      <div className="toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          {viewSyllabusId ? `Ground School courses/exams for this syllabus (${formatFleet(viewFleet)})` : 'Ground School courses/exams, by fleet (standard)'}
        </div>
        <button onClick={openCreateForm}>{showForm ? 'Cancel' : 'Add ground school item'}</button>
      </div>

      {showForm && (
        <form className="card" onSubmit={handleSubmit}>
          <div className="field">
            <label>Fleet{!editingId && !viewSyllabusId ? 's' : ''}</label>
            {editingId || viewSyllabusId ? (
              <select value={form.fleets[0]} onChange={(e) => setForm({ ...form, fleets: [e.target.value] })} disabled={!!viewSyllabusId}>
                {fleetOptions.map((f) => <option key={f} value={f}>{formatFleet(f)}</option>)}
              </select>
            ) : (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {fleetOptions.map((f) => (
                    <label key={f} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer' }}>
                      <input
                        type="checkbox" style={{ width: 'auto' }}
                        checked={form.fleets.includes(f)}
                        onChange={(e) => toggleFleet(f, e.target.checked)}
                      />
                      {formatFleet(f)}
                    </label>
                  ))}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
                  Creates this item for every fleet ticked - pilot and cabin attendant fleets can't be mixed in one item.
                </div>
              </>
            )}
          </div>
          <div className="field">
            <label>Category</label>
            {addingCategory || categories.length === 0 ? (
              <>
                <input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="New category name" required />
                {categories.length > 0 && (
                  <button type="button" onClick={() => { setAddingCategory(false); setForm({ ...form, category: categories[0] }); }} style={{ marginTop: 6 }}>
                    Choose an existing category instead
                  </button>
                )}
              </>
            ) : (
              <select
                value={form.category}
                onChange={(e) => {
                  if (e.target.value === NEW_CATEGORY_VALUE) { setAddingCategory(true); setForm({ ...form, category: '' }); }
                  else setForm({ ...form, category: e.target.value });
                }}
                required
              >
                <option value="">— Select category —</option>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                <option value={NEW_CATEGORY_VALUE}>+ Add new category</option>
              </select>
            )}
          </div>
          <div className="field">
            <label>Description</label>
            <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} required />
          </div>
          <div className="field">
            <label>Notes (optional)</label>
            <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </div>
          <div className="field">
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={form.required}
                onChange={(e) => setForm({ ...form, required: e.target.checked })}
                style={{ width: 'auto' }}
              />
              Required
            </label>
          </div>
          <button type="submit" className="primary">{editingId ? 'Save changes' : 'Create'}</button>
        </form>
      )}
      {error && <div className="error-text">{error}</div>}
      {notice && <div className="card" style={{ background: 'var(--bg-accent)', color: 'var(--text-accent)' }}>{notice}</div>}

      {Object.keys(byFleet).length === 0 && (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No ground school items yet.</div>
      )}
      {Object.entries(byFleet).map(([fleet, fleetItems]) => {
        const byCategory = fleetItems.reduce((acc, item) => {
          (acc[item.category] ||= []).push(item);
          return acc;
        }, {});
        const isExpanded = expandedFleet === fleet;

        return (
          <div key={fleet} className="card">
            <div className="row" style={{ cursor: 'pointer' }} onClick={() => setExpandedFleet(isExpanded ? null : fleet)}>
              <div style={{ flex: 1, fontWeight: 500 }}>{formatFleet(fleet)}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{fleetItems.length} items</div>
            </div>
            {isExpanded && Object.entries(byCategory).map(([category, categoryItems]) => (
              <div key={category} style={{ marginTop: 12 }}>
                <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 4 }}>{category}</div>
                {categoryItems.map((item) => (
                  <div key={item.id} className="row" style={{ cursor: 'default' }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 13 }}>{item.description}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                        {item.required ? 'required' : 'optional'}{item.notes ? ` · ${item.notes}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button onClick={() => openEditForm(item)}>Edit</button>
                      <button className="danger" onClick={() => remove(item)}>Remove</button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

// Syllabus curriculum items, by fleet/section/phase - one sub-tab of the
// Syllabus page (see SyllabusAdmin below), which is the single place all
// courses/forms/surveys get edited from.
const NEW_CATEGORY_VALUE = '__new__';
const NEW_SECTION_VALUE = '__new__';

function SyllabusItemsSection() {
  const { user } = useAuth();
  // Cabin Attendant Manager can edit the LOFT Package here too, but only
  // cabin attendant fleets - see syllabus.js forbiddenFleetForCaManager.
  const isCaManager = user.role === 'CA_MANAGER';
  const fleetOptions = isCaManager ? CA_FLEETS : FLEETS;
  const [items, setItems] = useState([]);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(() => ({ ...emptyForm(), fleets: [isCaManager ? CA_FLEETS[0] : 'DASH_8'] }));
  const [expandedFleet, setExpandedFleet] = useState(null);
  // Whether the Category field is showing a free-text box (for a brand new
  // category) rather than a dropdown of ones already in use for this
  // fleet/section - see categoryOptions below.
  const [addingCategory, setAddingCategory] = useState(false);
  // Standard (viewSyllabusId null) shows every fleet's standard curriculum
  // together, same as before named syllabi existed - picking a named one
  // (always single-fleet, see syllabi.js) narrows the whole section to
  // just that syllabus's own LOFT Package bucket instead.
  const [viewFleet, setViewFleet] = useState(fleetOptions[0]);
  const [viewSyllabusId, setViewSyllabusId] = useState(null);

  function load() {
    api.get(`/api/syllabus/items?syllabusId=${viewSyllabusId || ''}`).then(setItems).catch((e) => setError(e.message));
  }
  useEffect(load, [viewSyllabusId]);

  function openCreateForm() {
    // Already open (and not mid-edit) acts as Cancel; opening fresh from an
    // edit-in-progress or a closed state always lands on a blank form.
    const closing = showForm && !editingId;
    setEditingId(null);
    setForm({ ...emptyForm(), fleets: [viewSyllabusId ? viewFleet : fleetOptions[0]] });
    setAddingCategory(false);
    setShowForm(!closing);
  }

  function openEditForm(item) {
    setEditingId(item.id);
    setForm({
      fleets: [item.fleet],
      roleScope: item.roleScope,
      phase: item.phase,
      category: item.category,
      section: item.section,
      description: item.description,
      notes: item.notes || '',
      required: item.required,
    });
    setAddingCategory(false);
    setShowForm(true);
    // The edit form renders inline next to the item itself (see
    // renderItemForm below) rather than at the top of the page - make sure
    // the fleet card it lives in is actually expanded so it's visible.
    setExpandedFleet(item.fleet);
  }

  // Categories already used for any of the ticked fleets, for this section
  // - "the current list of categories from the relevant syllabus" the
  // operator wants to pick from, with a way to add a new one when needed.
  const categoryOptions = [...new Set(
    items.filter((i) => form.fleets.includes(i.fleet) && i.section === form.section).map((i) => i.category),
  )].sort();

  // Ticking a fleet from the other group (pilot vs CA) replaces the
  // selection - one item creation never spans both.
  function toggleFleet(f, checked) {
    if (checked && form.fleets.length > 0 && fleetGroup(f) !== fleetGroup(form.fleets[0])) {
      setForm({ ...form, fleets: [f] });
      return;
    }
    setForm({ ...form, fleets: checked ? [...form.fleets, f] : form.fleets.filter((x) => x !== f) });
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const { fleets, ...rest } = form;
    if (fleets.length === 0) { setError('Pick at least one fleet'); return; }
    try {
      // Cabin attendant LOFT Package items have no phase concept and no
      // captain/FO distinction (see TraineeDetail.jsx) - the form hides
      // both fields for a CA fleet, so force the values that mean "not
      // applicable" here rather than trusting whatever was last set while
      // the form may have been showing a pilot fleet.
      const isCa = fleetGroup(fleets[0]) === 'CA';
      const payload = { ...rest, phase: isCa ? 1 : Number(form.phase), roleScope: isCa ? 'BOTH' : form.roleScope, syllabusId: viewSyllabusId };
      let anyPending = false;
      if (editingId) {
        const res = await api.patch(`/api/syllabus/items/${editingId}`, { ...payload, fleet: fleets[0] });
        anyPending = !!res?.pending;
      } else {
        // One item per fleet ticked, so the same syllabus item can be
        // added for every pilot (or cabin crew) fleet in one go - only
        // possible for Standard, since a named syllabus is always
        // single-fleet (openCreateForm locks fleets to just viewFleet then).
        for (const fleet of fleets) {
          const res = await api.post('/api/syllabus/items', { ...payload, fleet });
          if (res?.pending) anyPending = true;
        }
      }
      setShowForm(false);
      setEditingId(null);
      setForm(emptyForm());
      load();
      if (anyPending) setNotice('Submitted for HOTC approval - this will appear once approved.');
    } catch (err) { setError(err.message); }
  }

  async function remove(item) {
    if (!window.confirm(`Permanently delete "${item.description}"? Any trainee's progress against it will be deleted too. This cannot be undone.`)) return;
    setError(null);
    setNotice(null);
    try {
      const res = await api.delete(`/api/syllabus/items/${item.id}`);
      load();
      if (res?.pending) setNotice('Deletion submitted for HOTC approval.');
    } catch (err) { setError(err.message); }
  }

  const byFleet = items.reduce((acc, item) => {
    (acc[item.fleet] ||= []).push(item);
    return acc;
  }, {});

  // Shared by the top "Add" form (create) and the inline per-item form
  // (edit) below - editing opens right where the item already is instead
  // of forcing a scroll back up to a shared form at the top of the page.
  function renderItemForm() {
    return (
      <form className="card" onSubmit={handleSubmit}>
        <div className="field">
          <label>Fleet{!editingId && !viewSyllabusId ? 's' : ''}</label>
          {editingId || viewSyllabusId ? (
            <select value={form.fleets[0]} onChange={(e) => setForm({ ...form, fleets: [e.target.value] })} disabled={!!viewSyllabusId}>
              {fleetOptions.map((f) => <option key={f} value={f}>{formatFleet(f)}</option>)}
            </select>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                {!isCaManager && <button type="button" onClick={() => setForm({ ...form, fleets: PILOT_FLEETS })}>All pilot fleets</button>}
                <button type="button" onClick={() => setForm({ ...form, fleets: CA_FLEETS })}>All cabin crew fleets</button>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {fleetOptions.map((f) => (
                  <label key={f} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer' }}>
                    <input
                      type="checkbox" style={{ width: 'auto' }}
                      checked={form.fleets.includes(f)}
                      onChange={(e) => toggleFleet(f, e.target.checked)}
                    />
                    {formatFleet(f)}
                  </label>
                ))}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
                Creates this item for every fleet ticked - pilot and cabin attendant fleets can't be mixed in one item.
              </div>
            </>
          )}
        </div>
        <div className="field">
          <label>Section</label>
          <select value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })}>
            {SECTIONS.map((s) => <option key={s} value={s}>{s === 'SYLLABUS' ? 'LOFT Package' : 'Line Training Discussion'}</option>)}
          </select>
        </div>
        {fleetGroup(form.fleets[0]) !== 'CA' && (
          <div className="grid2">
            <div className="field">
              <label>Role scope</label>
              <select value={form.roleScope} onChange={(e) => setForm({ ...form, roleScope: e.target.value })}>
                {ROLE_SCOPES.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Phase</label>
              <input type="number" min="1" value={form.phase} onChange={(e) => setForm({ ...form, phase: e.target.value })} required />
            </div>
          </div>
        )}
        <div className="field">
          <label>Category (section heading, e.g. "Pre-Departure" or "Fuel and Refuelling")</label>
          {addingCategory ? (
            <>
              <input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="New category name" required />
              {categoryOptions.length > 0 && (
                <button type="button" onClick={() => { setAddingCategory(false); setForm({ ...form, category: categoryOptions[0] }); }} style={{ marginTop: 6 }}>
                  Choose an existing category instead
                </button>
              )}
            </>
          ) : (
            <select
              value={form.category}
              onChange={(e) => {
                if (e.target.value === NEW_CATEGORY_VALUE) { setAddingCategory(true); setForm({ ...form, category: '' }); }
                else setForm({ ...form, category: e.target.value });
              }}
              required
            >
              <option value="">— Select category —</option>
              {categoryOptions.map((c) => <option key={c} value={c}>{c}</option>)}
              <option value={NEW_CATEGORY_VALUE}>+ Add new category</option>
            </select>
          )}
        </div>
        <div className="field">
          <label>Description</label>
          <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} required />
        </div>
        <div className="field">
          <label>Notes (optional){fleetGroup(form.fleets[0]) === 'CA' ? ' - one sub-point per line on the Discussion List' : ''}</label>
          <AutoTextarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} minHeight={38} />
        </div>
        {fleetGroup(form.fleets[0]) === 'CA' && form.section === 'SYLLABUS' && (
          <div style={{ fontSize: 12, color: 'var(--text-warning)', marginBottom: 10 }}>
            Cabin attendant flight sheets follow forms SA 541 and SA 542 and are built in - items added here don't appear on them.
          </div>
        )}
        <div className="field">
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              checked={form.required}
              onChange={(e) => setForm({ ...form, required: e.target.checked })}
              style={{ width: 'auto' }}
            />
            {fleetGroup(form.fleets[0]) === 'CA' ? 'Required' : 'Required to complete phase'}
          </label>
        </div>
        {error && <div className="error-text">{error}</div>}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit" className="primary">{editingId ? 'Save changes' : 'Create'}</button>
          <button type="button" onClick={() => { setShowForm(false); setEditingId(null); }}>Cancel</button>
        </div>
      </form>
    );
  }

  return (
    <div>
      <div className="grid2">
        <div className="field">
          <label>Fleet (which syllabus curriculum to browse)</label>
          <select value={viewFleet} onChange={(e) => { setViewFleet(e.target.value); setViewSyllabusId(null); }}>
            {fleetOptions.map((f) => <option key={f} value={f}>{formatFleet(f)}</option>)}
          </select>
        </div>
        <SyllabusPicker fleet={viewFleet} value={viewSyllabusId} onChange={setViewSyllabusId} />
      </div>

      <div className="toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          {viewSyllabusId ? `LOFT Package curriculum for this syllabus (${formatFleet(viewFleet)})` : 'LOFT Package curriculum, by fleet, section and phase (standard)'}
        </div>
        <button onClick={openCreateForm}>{showForm && !editingId ? 'Cancel' : 'Add LOFT Package item'}</button>
      </div>

      {showForm && !editingId && renderItemForm()}
      {!(showForm && !editingId) && error && <div className="error-text">{error}</div>}
      {notice && <div className="card" style={{ background: 'var(--bg-accent)', color: 'var(--text-accent)' }}>{notice}</div>}

      {Object.keys(byFleet).length === 0 && (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No LOFT Package items yet.</div>
      )}
      {Object.entries(byFleet).map(([fleet, fleetItems]) => {
        const bySection = fleetItems.reduce((acc, item) => {
          (acc[item.section] ||= {});
          (acc[item.section][item.category] ||= []).push(item);
          return acc;
        }, {});
        const isExpanded = expandedFleet === fleet;

        return (
          <div key={fleet} className="card">
            <div className="row" style={{ cursor: 'pointer' }} onClick={() => setExpandedFleet(isExpanded ? null : fleet)}>
              <div style={{ flex: 1, fontWeight: 500 }}>{formatFleet(fleet)}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{fleetItems.length} items</div>
            </div>
            {isExpanded && Object.entries(bySection).map(([section, categories]) => (
              <div key={section} style={{ marginTop: 12 }}>
                <div className="badge" style={{ background: 'var(--bg-accent)', color: 'var(--text-accent)', marginBottom: 8 }}>
                  {section === 'SYLLABUS' ? 'LOFT Package' : 'Line Training Discussion'}
                </div>
                {Object.entries(categories).map(([category, categoryItems]) => (
                  <div key={category} style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 4 }}>{category}</div>
                    {categoryItems.map((item) => (
                      editingId === item.id ? (
                        <div key={item.id} style={{ marginBottom: 8 }}>{renderItemForm()}</div>
                      ) : (
                        <div key={item.id} className="row" style={{ cursor: 'default' }}>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: 13 }}>{item.description}</div>
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                              {fleetGroup(fleet) === 'CA'
                                ? `${item.required ? 'Required' : 'Optional'}${item.notes ? ` · ${item.notes}` : ''}`
                                : `Phase ${item.phase} · ${item.roleScope}${item.required ? ' · required' : ''}${item.notes ? ` · ${item.notes}` : ''}`}
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button onClick={() => openEditForm(item)}>Edit</button>
                            <button className="danger" onClick={() => remove(item)}>Remove</button>
                          </div>
                        </div>
                      )
                    ))}
                  </div>
                ))}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

const OPTION_LABELS = ['1 — lowest', '2', '3', '4', '5 — highest'];

// Add/edit form for one performance criteria and its 5 behavioural
// descriptors (worst to best) - shared between "Add question" and
// "Edit" so the two stay in sync.
function QuestionForm({ initial, submitLabel, onSubmit, onCancel }) {
  const [text, setText] = useState(initial?.text || '');
  const [options, setOptions] = useState(initial?.options?.length === 5 ? initial.options : ['', '', '', '', '']);

  function updateOption(i, value) {
    setOptions((opts) => opts.map((o, idx) => (idx === i ? value : o)));
  }

  function submit(e) {
    e.preventDefault();
    if (!text.trim() || options.some((o) => !o.trim())) return;
    onSubmit({ text: text.trim(), options: options.map((o) => o.trim()) });
  }

  return (
    <form onSubmit={submit} className="card">
      <div className="field"><label>Performance criteria (e.g. Technique)</label><input value={text} onChange={(e) => setText(e.target.value)} required /></div>
      {OPTION_LABELS.map((label, i) => (
        <div className="field" key={i}>
          <label>{label}</label>
          <textarea value={options[i]} onChange={(e) => updateOption(i, e.target.value)} style={{ minHeight: 60 }} required />
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="submit" className="primary">{submitLabel}</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

// HOTC/HOFO manage the Continuous Improvement question bank here too -
// archiving keeps historical data intact but removes the question from new
// surveys going forward. Moved onto the Syllabus tab so all course/form/
// survey editing lives in one place.
function SurveyQuestionsSection() {
  const [questions, setQuestions] = useState([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [error, setError] = useState(null);

  function load() {
    api.get('/api/survey/questions?includeArchived=true').then(setQuestions).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function addQuestion(data) {
    setError(null);
    try {
      await api.post('/api/survey/questions', data);
      setShowAddForm(false);
      load();
    } catch (err) { setError(err.message); }
  }

  async function updateQuestion(id, patch) {
    setError(null);
    try {
      await api.patch(`/api/survey/questions/${id}`, patch);
      setEditingId(null);
      load();
    } catch (err) { setError(err.message); }
  }

  async function toggleArchive(q) {
    setError(null);
    try { await api.patch(`/api/survey/questions/${q.id}`, { archived: !q.archived }); load(); }
    catch (err) { setError(err.message); }
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Continuous Improvement survey questions</div>
        <button onClick={() => setShowAddForm((v) => !v)}>{showAddForm ? 'Cancel' : 'Add question'}</button>
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
        Each question is a performance criteria (e.g. "Technique") with 5 behavioural descriptors, worst to best - the assessor picks whichever one matches. Archiving keeps past data but drops the question from new surveys.
      </div>
      {error && <div className="error-text">{error}</div>}

      {showAddForm && <QuestionForm submitLabel="Add question" onSubmit={addQuestion} />}

      {questions.length === 0 && <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No questions yet - add your first one above.</div>}
      {questions.map((q) => (
        <div key={q.id} className="card">
          {editingId === q.id ? (
            <QuestionForm initial={q} submitLabel="Save changes" onSubmit={(data) => updateQuestion(q.id, data)} onCancel={() => setEditingId(null)} />
          ) : (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontWeight: 500, opacity: q.archived ? 0.6 : 1 }}>{q.text}{q.archived ? ' (archived)' : ''}</div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={() => setEditingId(q.id)}>Edit</button>
                <button onClick={() => toggleArchive(q)}>{q.archived ? 'Unarchive' : 'Archive'}</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

const CHECK_FORM_TABS = [
  { key: 'EMERGENCY_PROCEDURES', label: 'Emergency Procedures' },
  { key: 'PROFICIENCY_CHECK', label: 'Proficiency Check / IPC' },
  { key: 'CABIN_ATTENDANT_LINE_CHECK', label: 'Line Check (CA)' },
  { key: 'PILOT_LINE_CHECK', label: 'Line Check (Pilot)' },
  { key: 'CHECK_TO_LINE', label: 'Check to Line (Pilot)' },
  { key: 'GROUND_INSTRUCTOR_COMPETENCY', label: 'Ground Instructor Check' },
  { key: 'PERSONNEL_AIR_COMPETENCY', label: 'Personnel (Air) Competency Check' },
  // Upgrade Record briefing checklists (SA 507/510/522/523) - see
  // UpgradeRecordForm.jsx, which fetches these the same way as every other
  // check form's item list instead of a hardcoded array.
  ...Object.keys(UPGRADE_VARIANTS).map((variant) => ({
    key: `UPGRADE_${variant}`, label: `${UPGRADE_VARIANTS[variant].label} - Briefing`,
  })),
  // SA 507's FSM E5.2.3 required simulator training - Training Captain
  // upgrade only, see UpgradeRecordForm.jsx's Simulator tab.
  { key: 'UPGRADE_TRAINING_CAPTAIN_SIMULATOR', label: 'Training Captain Upgrade - Simulator Training' },
  // Captain in Training Preliminary/Final Assessment (SA 567/568) - see
  // CaptainInTrainingForm.jsx.
  { key: 'CAPTAIN_IN_TRAINING_PRELIMINARY', label: 'Captain in Training - Preliminary Assessment' },
  { key: 'CAPTAIN_IN_TRAINING_FINAL', label: 'Captain in Training - Final Assessment' },
  // SA 538 - see FlightStandardsRecurrentTraining.jsx. No Pass/Fail on the
  // paper form, just 7 plain tick criteria.
  { key: 'FLIGHT_STANDARDS_RECURRENT_TRAINING', label: 'Flight Standards Pilot Recurrent Training' },
];

// No MOS reference for any of these form keys - they don't need the
// general MOS field the aviation check forms use. Most of these also never
// expose an item-type selector at all (kind stays 'tick', irrelevant to
// their own custom tick-only UI) - Captain in Training is the exception,
// which gets its own three-way kind selector below instead.
const NO_KIND_OR_MOS_FORMS = [
  'GROUND_INSTRUCTOR_COMPETENCY', 'PERSONNEL_AIR_COMPETENCY',
  ...Object.keys(UPGRADE_VARIANTS).map((v) => `UPGRADE_${v}`),
  'UPGRADE_TRAINING_CAPTAIN_SIMULATOR',
  'CAPTAIN_IN_TRAINING_PRELIMINARY', 'CAPTAIN_IN_TRAINING_FINAL',
  'FLIGHT_STANDARDS_RECURRENT_TRAINING',
];
const CIT_FORM_KEYS = ['CAPTAIN_IN_TRAINING_PRELIMINARY', 'CAPTAIN_IN_TRAINING_FINAL'];

// Check to Line items vary per pilot fleet (the cabin attendant Check to
// Line items are a fixed 6-item list, not admin-editable here).
const CTL_FLEET_TABS = [
  { key: 'DASH_8', label: 'Dash 8' },
  { key: 'FOKKER_100', label: 'Fokker 100' },
  { key: 'METRO_23', label: 'Metro 23' },
];

const emptyCheckFormItemForm = (formKey, fleet) => ({
  formKey, fleet: fleet || '', section: '', kind: CIT_FORM_KEYS.includes(formKey) ? 'satisfactory' : 'tick', description: '', notes: '', mos: '', ipcOnly: false,
  referenceDocument: '', referenceDocumentName: '',
});

// Reads an arbitrary file (PDF, image - a reference document isn't
// necessarily a photo) as a base64 data URI, same storage approach as crew
// licence photos - unlike lib/imageCompress.js's compressImage, this
// doesn't assume the file decodes as an <img>, so it works for a PDF too.
function readFileAsDataUri(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read that file'));
    reader.readAsDataURL(file);
  });
}

// One item list, editable here, drives the real Emergency Procedures,
// Proficiency Check/IPC, Cabin Attendant Line Check, pilot Line Check,
// pilot Check to Line, Ground Instructor Competency Check and Personnel
// (Air) Competency Check forms (see EpChecks.jsx/ProficiencyChecks.jsx/
// CaChecks.jsx/PilotLineCheck.jsx/CtlForm.jsx/GroundInstructorCheckForm.jsx/
// PersonnelCompetencyCheckForm.jsx) instead of being fixed in source code.
function CheckFormItemsSection() {
  const [formKey, setFormKey] = useState('EMERGENCY_PROCEDURES');
  const [ctlFleet, setCtlFleet] = useState('DASH_8');
  const [items, setItems] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(emptyCheckFormItemForm(formKey));
  const [error, setError] = useState(null);
  const isCtl = formKey === 'CHECK_TO_LINE';
  // Sections are grouped under named headings (e.g. "3.1 Pre-flight" etc.) -
  // picking from the headings already in use avoids near-duplicate sections
  // from a typo or slightly different wording, with a way to add a
  // genuinely new one when needed.
  const [addingSection, setAddingSection] = useState(false);
  // Standard (viewSyllabusId null) is every check form's usual item list,
  // same as before named syllabi existed - picking a named one narrows
  // this tab's list to just that syllabus's own wholly separate item set
  // (see syllabi.js). The fleet picker here is just for browsing which
  // fleet's named syllabi to choose from, independent of this form key's
  // own fleet scoping (e.g. Check to Line's ctlFleet tabs above).
  const [viewFleet, setViewFleet] = useState('DASH_8');
  const [viewSyllabusId, setViewSyllabusId] = useState(null);

  function load() {
    const fleetParam = isCtl ? `&fleet=${ctlFleet}` : '';
    api.get(`/api/check-form-items?formKey=${formKey}${fleetParam}&includeArchived=true&syllabusId=${viewSyllabusId || ''}`).then(setItems).catch((e) => setError(e.message));
  }
  useEffect(load, [formKey, ctlFleet, viewSyllabusId]);

  const sectionOptions = [...new Set(items.map((i) => i.section).filter(Boolean))].sort();

  function openCreateForm() {
    setEditingId(null);
    setForm(emptyCheckFormItemForm(formKey, isCtl ? ctlFleet : ''));
    setAddingSection(false);
    setShowForm((v) => !v);
  }

  function openEditForm(item) {
    setEditingId(item.id);
    setForm({
      formKey, fleet: item.fleet || '', section: item.section || '', kind: item.kind, description: item.description,
      notes: item.notes || '', mos: item.mos || '', ipcOnly: item.ipcOnly,
      referenceDocument: item.referenceDocument || '', referenceDocumentName: item.referenceDocumentName || '',
    });
    setAddingSection(false);
    setShowForm(true);
  }

  async function attachReferenceDocument(file) {
    if (!file) return;
    try {
      const dataUri = await readFileAsDataUri(file);
      setForm((f) => ({ ...f, referenceDocument: dataUri, referenceDocumentName: file.name }));
    } catch (err) { setError(err.message); }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError(null);
    try {
      const payload = {
        fleet: form.fleet || null, section: form.section || null, kind: form.kind,
        description: form.description, notes: form.notes || null, mos: form.mos || null, ipcOnly: form.ipcOnly,
        syllabusId: viewSyllabusId,
        referenceDocument: form.referenceDocument || null, referenceDocumentName: form.referenceDocumentName || null,
      };
      if (editingId) {
        await api.patch(`/api/check-form-items/${editingId}`, payload);
      } else {
        await api.post('/api/check-form-items', { ...payload, formKey });
      }
      setShowForm(false);
      setEditingId(null);
      setForm(emptyCheckFormItemForm(formKey, isCtl ? ctlFleet : ''));
      load();
    } catch (err) { setError(err.message); }
  }

  async function toggleArchive(item) {
    setError(null);
    try { await api.patch(`/api/check-form-items/${item.id}`, { archived: !item.archived }); load(); }
    catch (err) { setError(err.message); }
  }

  async function remove(item) {
    if (!window.confirm(`Permanently delete "${item.description}"? This cannot be undone.`)) return;
    setError(null);
    try { await api.delete(`/api/check-form-items/${item.id}`); load(); }
    catch (err) { setError(err.message); }
  }

  const bySection = items.reduce((acc, item) => {
    (acc[item.section || '—'] ||= []).push(item);
    return acc;
  }, {});

  return (
    <div>
      <div className="grid2">
        <div className="field">
          <label>Fleet (which syllabus's item list to browse)</label>
          <select value={viewFleet} onChange={(e) => { setViewFleet(e.target.value); setViewSyllabusId(null); }}>
            {FLEETS.map((f) => <option key={f} value={f}>{formatFleet(f)}</option>)}
          </select>
        </div>
        <SyllabusPicker fleet={viewFleet} value={viewSyllabusId} onChange={setViewSyllabusId} />
      </div>
      <TabBar
        tabs={CHECK_FORM_TABS}
        active={formKey}
        onSelect={(key) => { setFormKey(key); setShowForm(false); setEditingId(null); setAddingSection(false); setForm(emptyCheckFormItemForm(key, key === 'CHECK_TO_LINE' ? ctlFleet : '')); }}
      />
      {formKey === 'PILOT_LINE_CHECK' && (
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
          This is a minimal starter set for the Pilot Line Check (SA_490) - add the rest of the real
          form's items here. "Refresher training and check" is a special case handled by name and is
          always auto-ticked from the crew member's Refresher Training competency, not editable per check.
        </div>
      )}
      {isCtl && (
        <>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
            The cabin attendant Check to Line uses a fixed 6-item list and isn't editable here.
          </div>
          <TabBar
            sub tabs={CTL_FLEET_TABS}
            active={ctlFleet}
            onSelect={(fleet) => { setCtlFleet(fleet); setShowForm(false); setEditingId(null); setForm(emptyCheckFormItemForm(formKey, fleet)); }}
          />
        </>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '1rem' }}>
        <button onClick={openCreateForm}>{showForm ? 'Cancel' : 'Add item'}</button>
      </div>

      {showForm && (
        <form className="card" onSubmit={handleSubmit}>
          <div className="field">
            <label>Section (optional grouping heading)</label>
            {addingSection || sectionOptions.length === 0 ? (
              <>
                <input value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })} placeholder="New section name" />
                {sectionOptions.length > 0 && (
                  <button type="button" onClick={() => { setAddingSection(false); setForm({ ...form, section: sectionOptions[0] }); }} style={{ marginTop: 6 }}>
                    Choose an existing section instead
                  </button>
                )}
              </>
            ) : (
              <select
                value={form.section}
                onChange={(e) => {
                  if (e.target.value === NEW_SECTION_VALUE) { setAddingSection(true); setForm({ ...form, section: '' }); }
                  else setForm({ ...form, section: e.target.value });
                }}
              >
                <option value="">— No section —</option>
                {sectionOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                <option value={NEW_SECTION_VALUE}>+ Add new section</option>
              </select>
            )}
          </div>
          <div className="field"><label>Description</label><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} required /></div>
          {isCtl && (
            <div className="field"><label>Notes (optional)</label><input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
          )}
          {!isCtl && !NO_KIND_OR_MOS_FORMS.includes(formKey) && (
            <div className="field"><label>MOS reference (optional)</label><input value={form.mos} onChange={(e) => setForm({ ...form, mos: e.target.value })} /></div>
          )}
          {formKey === 'CABIN_ATTENDANT_LINE_CHECK' && (
            <div className="field">
              <label>Item type</label>
              <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                <option value="tick">Tick (S/X/N)</option>
                <option value="score_code">Score + code (NTS marker)</option>
              </select>
            </div>
          )}
          {formKey === 'PILOT_LINE_CHECK' && (
            <div className="field">
              <label>Item type</label>
              <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                <option value="tick">Tick (satisfactory/not)</option>
                <option value="tick_na">Tick or N/A</option>
                <option value="text">Free text</option>
                <option value="score">Score (1-5, no code)</option>
              </select>
            </div>
          )}
          {CIT_FORM_KEYS.includes(formKey) && (
            <div className="field">
              <label>Item type</label>
              <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                <option value="observation">Observation (Developing/Adequate/Strong + min standard met)</option>
                <option value="yesno">Yes/No</option>
                <option value="satisfactory">Satisfactory/Unsatisfactory</option>
              </select>
            </div>
          )}
          {formKey === 'PROFICIENCY_CHECK' && (
            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={form.ipcOnly} onChange={(e) => setForm({ ...form, ipcOnly: e.target.checked })} style={{ width: 'auto' }} />
                IPC and Proficiency Check only (not shown on a plain Proficiency Check)
              </label>
            </div>
          )}
          <div className="field">
            <label>Reference document (optional - PDF or image, shown as a small icon next to this item on the real check form)</label>
            {form.referenceDocumentName && (
              <div style={{ fontSize: 12, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                {form.referenceDocumentName}
                <button type="button" onClick={() => setForm({ ...form, referenceDocument: '', referenceDocumentName: '' })}>Remove</button>
              </div>
            )}
            <input type="file" accept="application/pdf,image/*" onChange={(e) => attachReferenceDocument(e.target.files[0])} />
          </div>
          <button type="submit" className="primary">{editingId ? 'Save changes' : 'Create'}</button>
        </form>
      )}
      {error && <div className="error-text">{error}</div>}

      {items.length === 0 && <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>No items yet.</div>}
      {Object.entries(bySection).map(([section, sectionItems]) => (
        <div key={section} className="card">
          <div style={{ fontWeight: 500, marginBottom: 8 }}>{section}</div>
          {sectionItems.map((item) => (
            <div key={item.id} className="row" style={{ cursor: 'default' }}>
              <div style={{ flex: 1, opacity: item.archived ? 0.6 : 1 }}>
                <div style={{ fontSize: 13 }}>
                  {item.description}{item.archived ? ' (archived)' : ''}
                  <ReferenceDocIcon document={item.referenceDocument} name={item.referenceDocumentName} />
                </div>
                {item.notes && <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{item.notes}</div>}
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  {item.mos ? `MOS ${item.mos}` : ''}{item.ipcOnly ? ' · IPC only' : ''}
                  {item.kind === 'score_code' ? ' · Score + code' : ''}
                  {item.kind === 'text' ? ' · Free text' : ''}
                  {item.kind === 'score' ? ' · Score (1-5)' : ''}
                  {item.kind === 'tick_na' ? ' · Tick or N/A' : ''}
                  {item.kind === 'observation' ? ' · Observation + min standard' : ''}
                  {item.kind === 'yesno' ? ' · Yes/No' : ''}
                  {item.kind === 'satisfactory' ? ' · Satisfactory/Unsatisfactory' : ''}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={() => openEditForm(item)}>Edit</button>
                <button onClick={() => toggleArchive(item)}>{item.archived ? 'Unarchive' : 'Archive'}</button>
                <button className="danger" onClick={() => remove(item)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// Competency types (Dangerous Goods, First Aid, etc.) - every active one
// is required for every crew member automatically (see crew.js GET
// /:id/competencies), so managing this list is the only "add a
// competency" step there is. No dropdown on the crew side - just this
// shared, extensible catalog.
const APPLIES_TO_LABELS = { PILOT: 'Pilots only', CABIN_ATTENDANT: 'Cabin attendants only' };

// Further scopes a competency to crew who are also linked to a staff account
// holding one of these roles (e.g. a competency only Examiners need) - see
// 0077_competency_type_staff_roles.sql. Leaving none ticked applies to every
// crew member it otherwise would.
const STAFF_ROLE_VALUES = ['EXAMINER', 'CC', 'TRAINING_CAPTAIN', 'SIMULATOR_ONLY', 'CA_TRAINER', 'CA_CHECKER', 'CA_MANAGER', 'GROUND_INSTRUCTOR', 'HOTC', 'HOFO', 'ALTERNATE'];

function StaffRolePicker({ value, onChange }) {
  function toggle(r) {
    onChange(value.includes(r) ? value.filter((x) => x !== r) : [...value, r]);
  }
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {STAFF_ROLE_VALUES.map((r) => (
        <div
          key={r}
          onClick={() => toggle(r)}
          style={{
            padding: '6px 12px', border: '0.5px solid var(--border-strong)', borderRadius: 8,
            cursor: 'pointer', fontSize: 13,
            background: value.includes(r) ? 'var(--bg-accent)' : 'var(--surface-2)',
            color: value.includes(r) ? 'var(--text-accent)' : 'inherit',
          }}
        >{formatUserRole(r)}</div>
      ))}
    </div>
  );
}

function CompetencyFleetPicker({ value, onChange }) {
  function toggle(f) {
    onChange(value.includes(f) ? value.filter((x) => x !== f) : [...value, f]);
  }
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {FLEETS.map((f) => (
        <div
          key={f}
          onClick={() => toggle(f)}
          style={{
            padding: '6px 12px', border: '0.5px solid var(--border-strong)', borderRadius: 8,
            cursor: 'pointer', fontSize: 13,
            background: value.includes(f) ? 'var(--bg-accent)' : 'var(--surface-2)',
            color: value.includes(f) ? 'var(--text-accent)' : 'inherit',
          }}
        >{formatFleet(f)}</div>
      ))}
    </div>
  );
}

// How long a course lasts: it expires that long after its completion date.
// Held in the form as { number, unit, firstNumber, firstUnit }, number ''
// meaning no period (the expiry is typed by hand).
const NO_PERIOD = { number: '', unit: 'YEARS', firstNumber: '', firstUnit: 'MONTHS', monthEnd: false };
const periodFromType = (t) => ({
  number: t.validNumber || '', unit: t.validUnit || 'YEARS', firstNumber: t.firstValidNumber || '', firstUnit: t.firstValidUnit || 'MONTHS', monthEnd: !!t.expiresEndOfMonth,
});
const periodToSave = (p) => ({
  validNumber: p.number ? Number(p.number) : null,
  validUnit: p.number ? p.unit : null,
  firstValidNumber: p.number && p.firstNumber ? Number(p.firstNumber) : null,
  firstValidUnit: p.number && p.firstNumber ? p.firstUnit : null,
  expiresEndOfMonth: !!(p.number && p.monthEnd),
});
const periodWords = (number, unit) => `${number} ${number === 1 ? unit.toLowerCase().slice(0, -1) : unit.toLowerCase()}`;

// Courses with a rule of their own take no period.
function ownRule(name) {
  if (/^human factors\s*-\s*[123]$/i.test((name || '').trim())) return 'Human Factors rule';
  if (name === 'Refresher Training') return 'due date follows the line check';
  return null;
}

function periodSummary(t) {
  if (ownRule(t.name)) return ownRule(t.name);
  if (!t.validNumber) return 'due date typed by hand';
  if (t.firstValidNumber) return `first ${periodWords(t.firstValidNumber, t.firstValidUnit)}, then ${periodWords(t.validNumber, t.validUnit)}${t.expiresEndOfMonth ? ', to the end of the month' : ''}`;
  return `valid ${periodWords(t.validNumber, t.validUnit)}${t.expiresEndOfMonth ? ', to the end of the month' : ''}`;
}

function PeriodFields({ name, value, onChange }) {
  if (ownRule(name)) return <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 8 }}>No period to set: {ownRule(name)}.</div>;
  const box = (numberKey, unitKey, label) => (
    <div className="field" style={{ margin: 0 }}>
      <label>{label}</label>
      <div style={{ display: 'flex', gap: 6 }}>
        <input
          type="number" min="1" max="3650" step="1" style={{ width: 90 }} aria-label={label}
          value={value[numberKey]} onChange={(e) => onChange({ ...value, [numberKey]: e.target.value })}
        />
        <select style={{ width: 110 }} aria-label={`${label} unit`} value={value[unitKey]} onChange={(e) => onChange({ ...value, [unitKey]: e.target.value })}>
          <option value="DAYS">days</option>
          <option value="MONTHS">months</option>
          <option value="YEARS">years</option>
        </select>
      </div>
    </div>
  );
  return (
    <div style={{ marginBottom: 8 }}>
      <div className="grid2">
        {box('number', 'unit', 'Valid for (blank = due date typed by hand)')}
        {box('firstNumber', 'firstUnit', 'First time only, if different (otherwise blank)')}
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginTop: 6 }}>
        <input type="checkbox" checked={!!value.monthEnd} onChange={(e) => onChange({ ...value, monthEnd: e.target.checked })} />
        Expires at the end of that month (e.g. Dangerous Goods)
      </label>
    </div>
  );
}

function CompetencyTypesSection() {
  const [types, setTypes] = useState([]);
  const [period, setPeriod] = useState(NO_PERIOD);
  const [editingPeriod, setEditingPeriod] = useState(NO_PERIOD);
  const [name, setName] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [appliesTo, setAppliesTo] = useState('');
  const [fleets, setFleets] = useState([]);
  const [staffRoles, setStaffRoles] = useState([]);
  const [editingId, setEditingId] = useState(null);
  const [editingName, setEditingName] = useState('');
  const [editingCourseCode, setEditingCourseCode] = useState('');
  const [editingAppliesTo, setEditingAppliesTo] = useState('');
  const [editingFleets, setEditingFleets] = useState([]);
  const [editingStaffRoles, setEditingStaffRoles] = useState([]);
  const [error, setError] = useState(null);
  // Standard (viewSyllabusId null) is every crew member's ongoing
  // competency list, same as before named syllabi existed - picking a
  // named one narrows this to just that syllabus's own wholly separate
  // Competencies bucket (see syllabi.js). The fleet picker here is only
  // for browsing which fleet's named syllabi to choose from - a
  // competency type's own `fleets` scoping (below) is independent of it.
  const [viewFleet, setViewFleet] = useState(FLEETS[0]);
  const [viewSyllabusId, setViewSyllabusId] = useState(null);

  function load() {
    api.get(`/api/competency-types?includeArchived=true&syllabusId=${viewSyllabusId || ''}`).then(setTypes).catch((e) => setError(e.message));
  }
  useEffect(load, [viewSyllabusId]);

  async function addType(e) {
    e.preventDefault();
    if (!name.trim()) return;
    setError(null);
    try {
      await api.post('/api/competency-types', {
        name: name.trim(), courseCode: courseCode.trim() || null, appliesTo: appliesTo || null, fleets: fleets.length ? fleets : null,
        staffRoles: staffRoles.length ? staffRoles : null,
        syllabusId: viewSyllabusId,
        ...periodToSave(period),
      });
      setPeriod(NO_PERIOD);
      setName('');
      setCourseCode('');
      setAppliesTo('');
      setFleets([]);
      setStaffRoles([]);
      load();
    } catch (err) { setError(err.message); }
  }

  async function saveName(id) {
    if (!editingName.trim()) return;
    setError(null);
    try {
      await api.patch(`/api/competency-types/${id}`, {
        name: editingName.trim(), courseCode: editingCourseCode.trim() || null, appliesTo: editingAppliesTo || null, fleets: editingFleets.length ? editingFleets : null,
        staffRoles: editingStaffRoles.length ? editingStaffRoles : null,
        ...periodToSave(editingPeriod),
      });
      setEditingId(null);
      load();
    } catch (err) { setError(err.message); }
  }

  async function toggleArchive(t) {
    setError(null);
    try { await api.patch(`/api/competency-types/${t.id}`, { archived: !t.archived }); load(); }
    catch (err) { setError(err.message); }
  }

  async function remove(t) {
    if (!window.confirm(`Permanently delete "${t.name}"? Any crew member's dates already entered against it will be deleted too. This cannot be undone.`)) return;
    setError(null);
    try { await api.delete(`/api/competency-types/${t.id}`); load(); }
    catch (err) { setError(err.message); }
  }

  return (
    <div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
        Every active competency here is required for every crew member on this syllabus (unless scoped to pilots/cabin attendants, specific fleets, and/or a specific pilot staff role) - archiving one removes it from crew profiles going forward without losing past dates. A course expires on its completion date plus the period set here; changing a period applies to completions entered from then on.
      </div>
      <div className="grid2">
        <div className="field">
          <label>Fleet (which syllabus's Competencies to browse)</label>
          <select value={viewFleet} onChange={(e) => { setViewFleet(e.target.value); setViewSyllabusId(null); }}>
            {FLEETS.map((f) => <option key={f} value={f}>{formatFleet(f)}</option>)}
          </select>
        </div>
        <SyllabusPicker fleet={viewFleet} value={viewSyllabusId} onChange={setViewSyllabusId} />
      </div>
      <form className="card" onSubmit={addType}>
        <div className="grid2">
          <div className="field"><label>Add a competency</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Dangerous Goods" required /></div>
          <div className="field"><label>Course code (max 7 characters, exported to the rostering system)</label><input value={courseCode} onChange={(e) => setCourseCode(e.target.value.slice(0, 7))} maxLength={7} placeholder="e.g. DANGGDS" /></div>
        </div>
        <div className="field">
          <label>Applies to</label>
          <select value={appliesTo} onChange={(e) => setAppliesTo(e.target.value)}>
            <option value="">All crew</option>
            <option value="PILOT">Pilots only</option>
            <option value="CABIN_ATTENDANT">Cabin attendants only</option>
          </select>
        </div>
        <div className="field">
          <label>Fleets (leave none ticked for every fleet - e.g. tick only Fokker 100/Cabin Fokker 100 for a Fokker-specific course)</label>
          <CompetencyFleetPicker value={fleets} onChange={setFleets} />
        </div>
        <div className="field">
          <label>Staff roles (leave none ticked for every crew member - tick one or more to require this only of crew who are also staff with that role)</label>
          <StaffRolePicker value={staffRoles} onChange={setStaffRoles} />
        </div>
        <PeriodFields name={name} value={period} onChange={setPeriod} />
        <button type="submit" className="primary">Add</button>
      </form>
      {error && <div className="error-text">{error}</div>}

      {types.map((t) => (
        <div key={t.id} className="card" style={{ cursor: 'default' }}>
          {editingId === t.id ? (
            <>
              <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                <input style={{ flex: 1 }} value={editingName} onChange={(e) => setEditingName(e.target.value)} />
                <input style={{ width: 100 }} value={editingCourseCode} maxLength={7} placeholder="Code" onChange={(e) => setEditingCourseCode(e.target.value.slice(0, 7))} />
                <select value={editingAppliesTo} onChange={(e) => setEditingAppliesTo(e.target.value)} style={{ width: 180 }}>
                  <option value="">All crew</option>
                  <option value="PILOT">Pilots only</option>
                  <option value="CABIN_ATTENDANT">Cabin attendants only</option>
                </select>
              </div>
              <CompetencyFleetPicker value={editingFleets} onChange={setEditingFleets} />
              <div style={{ marginTop: 8 }}>
                <StaffRolePicker value={editingStaffRoles} onChange={setEditingStaffRoles} />
              </div>
              <div style={{ marginTop: 8 }}>
                <PeriodFields name={editingName} value={editingPeriod} onChange={setEditingPeriod} />
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <button onClick={() => saveName(t.id)}>Save</button>
                <button onClick={() => setEditingId(null)}>Cancel</button>
              </div>
            </>
          ) : (
            <div className="row" style={{ cursor: 'default' }}>
              <div style={{ flex: 1, fontWeight: 500, opacity: t.archived ? 0.6 : 1 }}>
                {t.name}
                <span style={{ marginLeft: 10, fontFamily: 'monospace', fontWeight: 400, color: t.courseCode ? 'var(--text-secondary)' : 'var(--text-warning)' }}>{t.courseCode || 'no code'}</span>
                {t.appliesTo ? ` (${APPLIES_TO_LABELS[t.appliesTo]})` : ''}
                {(t.fleets || []).length ? ` (${t.fleets.map(formatFleet).join(', ')} only)` : ''}
                {(t.staffRoles || []).length ? ` (${t.staffRoles.map(formatUserRole).join(', ')} only)` : ''}
                {t.archived ? ' (archived)' : ''}
                <div style={{ fontSize: 12, fontWeight: 400, color: 'var(--text-secondary)' }}>{periodSummary(t)}</div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={() => { setEditingPeriod(periodFromType(t)); setEditingId(t.id); setEditingName(t.name); setEditingCourseCode(t.courseCode || ''); setEditingAppliesTo(t.appliesTo || ''); setEditingFleets(t.fleets || []); setEditingStaffRoles(t.staffRoles || []); }}>Edit</button>
                <button onClick={() => toggleArchive(t)}>{t.archived ? 'Unarchive' : 'Archive'}</button>
                <button className="danger" onClick={() => remove(t)}>Delete</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// Master checklist for the Certificate Generator (frontend/src/pages/
// CertificateGenerator.jsx) - the operator's own Skippers paper
// certificate template's line items, editable here per the operator's
// explicit request to add/remove courses as required (see 0110 migration -
// this used to be a fixed list hardcoded in printBuilders.js). No
// fleet/role scoping like competency types - just a name and an order.
function CertificateChecklistSection() {
  const [items, setItems] = useState([]);
  const [label, setLabel] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editingLabel, setEditingLabel] = useState('');
  const [error, setError] = useState(null);

  function load() {
    api.get('/api/certificate-checklist?includeArchived=true').then(setItems).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function addItem(e) {
    e.preventDefault();
    if (!label.trim()) return;
    setError(null);
    try {
      await api.post('/api/certificate-checklist', { label: label.trim() });
      setLabel('');
      load();
    } catch (err) { setError(err.message); }
  }

  async function saveLabel(id) {
    if (!editingLabel.trim()) return;
    setError(null);
    try {
      await api.patch(`/api/certificate-checklist/${id}`, { label: editingLabel.trim() });
      setEditingId(null);
      load();
    } catch (err) { setError(err.message); }
  }

  async function toggleArchive(item) {
    setError(null);
    try { await api.patch(`/api/certificate-checklist/${item.id}`, { archived: !item.archived }); load(); }
    catch (err) { setError(err.message); }
  }

  async function remove(item) {
    if (!window.confirm(`Permanently delete "${item.label}" from the certificate checklist? This cannot be undone.`)) return;
    setError(null);
    try { await api.delete(`/api/certificate-checklist/${item.id}`); load(); }
    catch (err) { setError(err.message); }
  }

  return (
    <div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
        The full list of courses offered as tickable lines on a Certificate Generator certificate - archiving one hides it from new certificates without affecting any already printed.
      </div>
      <form className="card" onSubmit={addItem}>
        <div className="field"><label>Add a checklist item</label><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. CPR Training" required /></div>
        <button type="submit" className="primary">Add</button>
      </form>
      {error && <div className="error-text">{error}</div>}

      {items.map((item) => (
        <div key={item.id} className="card" style={{ cursor: 'default' }}>
          {editingId === item.id ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <input style={{ flex: 1 }} value={editingLabel} onChange={(e) => setEditingLabel(e.target.value)} />
              <button onClick={() => saveLabel(item.id)}>Save</button>
              <button onClick={() => setEditingId(null)}>Cancel</button>
            </div>
          ) : (
            <div className="row" style={{ cursor: 'default' }}>
              <div style={{ flex: 1, fontWeight: 500, opacity: item.archived ? 0.6 : 1 }}>
                {item.label}{item.archived ? ' (archived)' : ''}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={() => { setEditingId(item.id); setEditingLabel(item.label); }}>Edit</button>
                <button onClick={() => toggleArchive(item)}>{item.archived ? 'Unarchive' : 'Archive'}</button>
                <button className="danger" onClick={() => remove(item)}>Delete</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// Dropdown list for the "Document name" field on a crew member's
// Documents tab (see CrewDetail.jsx DocumentsTab) - previously free text,
// now selected from a list managed here per the operator's explicit
// request (see 0111 migration). No fleet/role scoping - just a name and
// an order, same shape as CertificateChecklistSection above.
function DocumentNamesSection() {
  const [items, setItems] = useState([]);
  const [label, setLabel] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editingLabel, setEditingLabel] = useState('');
  const [error, setError] = useState(null);

  function load() {
    api.get('/api/document-names?includeArchived=true').then(setItems).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function addItem(e) {
    e.preventDefault();
    if (!label.trim()) return;
    setError(null);
    try {
      await api.post('/api/document-names', { label: label.trim() });
      setLabel('');
      load();
    } catch (err) { setError(err.message); }
  }

  async function saveLabel(id) {
    if (!editingLabel.trim()) return;
    setError(null);
    try {
      await api.patch(`/api/document-names/${id}`, { label: editingLabel.trim() });
      setEditingId(null);
      load();
    } catch (err) { setError(err.message); }
  }

  async function toggleArchive(item) {
    setError(null);
    try { await api.patch(`/api/document-names/${item.id}`, { archived: !item.archived }); load(); }
    catch (err) { setError(err.message); }
  }

  async function remove(item) {
    if (!window.confirm(`Permanently delete "${item.label}" from the document name list? This cannot be undone.`)) return;
    setError(null);
    try { await api.delete(`/api/document-names/${item.id}`); load(); }
    catch (err) { setError(err.message); }
  }

  return (
    <div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
        The dropdown list offered for "Document name" when a crew member's Documents tab imports a single PDF - archiving one hides it from the dropdown without affecting any document already filed under that name.
      </div>
      <form className="card" onSubmit={addItem}>
        <div className="field"><label>Add a document name</label><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Dangerous Goods Certificate" required /></div>
        <button type="submit" className="primary">Add</button>
      </form>
      {error && <div className="error-text">{error}</div>}

      {items.map((item) => (
        <div key={item.id} className="card" style={{ cursor: 'default' }}>
          {editingId === item.id ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <input style={{ flex: 1 }} value={editingLabel} onChange={(e) => setEditingLabel(e.target.value)} />
              <button onClick={() => saveLabel(item.id)}>Save</button>
              <button onClick={() => setEditingId(null)}>Cancel</button>
            </div>
          ) : (
            <div className="row" style={{ cursor: 'default' }}>
              <div style={{ flex: 1, fontWeight: 500, opacity: item.archived ? 0.6 : 1 }}>
                {item.label}{item.archived ? ' (archived)' : ''}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={() => { setEditingId(item.id); setEditingLabel(item.label); }}>Edit</button>
                <button onClick={() => toggleArchive(item)}>{item.archived ? 'Unarchive' : 'Archive'}</button>
                <button className="danger" onClick={() => remove(item)}>Delete</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// The Personal Development topics that rotate through the years. A staff
// member's Personal Development file (FS Staff page) is filed under one of
// these with the date it was completed. Archiving hides a topic from the picker
// without touching files already filed under it; renaming carries over to them.
function PersonalDevelopmentTopicsSection() {
  const [topics, setTopics] = useState([]);
  const [name, setName] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editingName, setEditingName] = useState('');
  const [error, setError] = useState(null);

  function load() {
    api.get('/api/personal-development-topics?includeArchived=true').then(setTopics).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function addTopic(e) {
    e.preventDefault();
    if (!name.trim()) return;
    setError(null);
    try { await api.post('/api/personal-development-topics', { name: name.trim() }); setName(''); load(); }
    catch (err) { setError(err.message); }
  }

  async function saveName(id) {
    if (!editingName.trim()) return;
    setError(null);
    try { await api.patch(`/api/personal-development-topics/${id}`, { name: editingName.trim() }); setEditingId(null); load(); }
    catch (err) { setError(err.message); }
  }

  async function toggleArchive(topic) {
    setError(null);
    try { await api.patch(`/api/personal-development-topics/${topic.id}`, { archived: !topic.archived }); load(); }
    catch (err) { setError(err.message); }
  }

  return (
    <div style={{ marginTop: 24 }}>
      <div style={{ fontWeight: 500, marginBottom: 4 }}>Personal Development topics</div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
        The topics that cycle through Personal Development (for example 3 or 4 topics, each coming round again every 3-4 years). Staff evidence on the FS Staff page is filed under one of these with the date it was completed. Archiving a topic hides it from the list without affecting files already filed under it.
      </div>
      <form className="card" onSubmit={addTopic}>
        <div className="field"><label>Add a topic</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Fatigue and Wellbeing" required /></div>
        <button type="submit" className="primary">Add</button>
      </form>
      {error && <div className="error-text">{error}</div>}
      {topics.map((t) => (
        <div key={t.id} className="card" style={{ cursor: 'default' }}>
          {editingId === t.id ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <input style={{ flex: 1 }} value={editingName} onChange={(e) => setEditingName(e.target.value)} />
              <button onClick={() => saveName(t.id)}>Save</button>
              <button onClick={() => setEditingId(null)}>Cancel</button>
            </div>
          ) : (
            <div className="row" style={{ cursor: 'default' }}>
              <div style={{ flex: 1, fontWeight: 500, opacity: t.archived ? 0.6 : 1 }}>{t.name}{t.archived ? ' (archived)' : ''}</div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={() => { setEditingId(t.id); setEditingName(t.name); }}>Rename</button>
                <button onClick={() => toggleArchive(t)}>{t.archived ? 'Unarchive' : 'Archive'}</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// The form number (SA###), revision and instructor reference document shown on
// each form - on screen above the form and in the footer of every page of its
// print ("Form SA### Rev 27/01"), plus the line "Check conducted IAW specific
// Instructor Reference Documents <number>" on the check forms. Every form starts
// on the placeholders SA### and DOC###, and on revision 27/01, until the real
// values are confirmed here.
function InstructorReferenceDocsSection() {
  const [rows, setRows] = useState([]);
  const [values, setValues] = useState({});
  const [savedKey, setSavedKey] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    api.get('/api/reference-docs')
      .then((list) => { setRows(list); setValues(Object.fromEntries(list.map((r) => [r.formKey, { formNumber: r.formNumber, revision: r.revision, docRef: r.docRef }]))); })
      .catch((e) => setError(e.message));
  }, []);

  const trimmed = (key) => ({
    formNumber: (values[key]?.formNumber || '').trim(),
    revision: (values[key]?.revision || '').trim(),
    docRef: (values[key]?.docRef || '').trim(),
  });
  const changed = (row) => {
    const v = trimmed(row.formKey);
    return v.formNumber !== row.formNumber || v.revision !== row.revision || v.docRef !== row.docRef;
  };
  const valid = (row) => { const v = trimmed(row.formKey); return !!(v.formNumber && v.revision && v.docRef); };

  function edit(key, field, value) {
    setSavedKey(null);
    setValues((all) => ({ ...all, [key]: { ...all[key], [field]: value } }));
  }

  async function save(row) {
    const v = trimmed(row.formKey);
    if (!valid(row)) return;
    setError(null);
    try {
      await api.put(`/api/reference-docs/${row.formKey}`, v);
      setReferenceDocLocal(row.formKey, v);
      setValues((all) => ({ ...all, [row.formKey]: v }));
      setRows((list) => list.map((r) => (r.formKey === row.formKey ? { ...r, ...v } : r)));
      setSavedKey(row.formKey);
    } catch (err) { setError(err.message); }
  }

  return (
    <div style={{ marginTop: 24 }}>
      <div style={{ fontWeight: 500, marginBottom: 4 }}>Form numbers, revisions and Instructor Reference Documents</div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
        Every form shows "Form [number] Rev [revision]" on screen and in the footer of every page of its print. The check forms also carry the line "Check conducted IAW specific Instructor Reference Documents" followed by the reference set here. SA### and DOC### are shown until you confirm the real numbers; every form starts on revision 27/01. More than one reference can be entered, e.g. "DOC123, DOC124".
      </div>
      {error && <div className="error-text">{error}</div>}
      {rows.map((row) => (
        <div key={row.formKey} className="card" style={{ cursor: 'default' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 220px', fontSize: 13, fontWeight: 500 }}>{row.label}</div>
            <input
              style={{ flex: '0 1 110px' }} maxLength={30} aria-label={`${row.label} form number`} value={values[row.formKey]?.formNumber ?? ''}
              onChange={(e) => edit(row.formKey, 'formNumber', e.target.value)} placeholder="SA###"
            />
            <input
              style={{ flex: '0 1 90px' }} maxLength={30} aria-label={`${row.label} revision`} value={values[row.formKey]?.revision ?? ''}
              onChange={(e) => edit(row.formKey, 'revision', e.target.value)} placeholder="27/01"
            />
            <input
              style={{ flex: '0 1 170px' }} maxLength={60} aria-label={`${row.label} instructor reference`} value={values[row.formKey]?.docRef ?? ''}
              onChange={(e) => edit(row.formKey, 'docRef', e.target.value)} placeholder="DOC###"
            />
            <button className="primary" onClick={() => save(row)} disabled={!valid(row) || !changed(row)}>Save</button>
            {savedKey === row.formKey && <span style={{ fontSize: 12, color: 'var(--text-success)' }}>Saved</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

// Codes for the recurrent checks (Emergency Procedures, Line Check, IPC and
// so on), shown at the bottom of the Competencies tab so every code the
// Currency Overview CSV export writes is managed in one place. The names are
// fixed - they're the exact names the rostering system expects - only the
// code can be changed. Older code rows that match none of them are listed
// last so nothing is hidden, and can be deleted.
function RecurrentCheckCodes() {
  const [items, setItems] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [error, setError] = useState(null);

  function load() {
    api.get('/api/course-codes/checks').then(setItems).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function save(item) {
    const code = (drafts[item.name] ?? item.code ?? '').trim();
    if (code === (item.code || '')) return;
    setError(null);
    try {
      await api.put('/api/course-codes/checks', { name: item.name, code });
      setDrafts((d) => { const { [item.name]: _drop, ...rest } = d; return rest; });
      load();
    } catch (err) { setError(err.message); }
  }

  async function remove(item) {
    if (!window.confirm(`Delete the code for "${item.name}"? It doesn't match any check the export writes.`)) return;
    setError(null);
    try { await api.delete(`/api/course-codes/${item.id}`); load(); }
    catch (err) { setError(err.message); }
  }

  return (
    <div style={{ marginTop: '2rem' }}>
      <div style={{ fontWeight: 500, marginBottom: 4 }}>Recurrent check codes</div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
        The names and codes the Currency Overview CSV export writes for the recurrent checks, split by aircraft. Names are fixed to what the rostering system expects; edit the code (up to 7 characters) and click away to save. A check with no code exports with an auto-generated placeholder instead.
      </div>
      {error && <div className="error-text">{error}</div>}
      {items.map((item) => (
        <div key={item.name} className="card" style={{ cursor: 'default' }}>
          <div className="row" style={{ cursor: 'default' }}>
            <div style={{ flex: 1, fontWeight: 500 }}>
              {item.name}
              {!item.fixed && <span style={{ marginLeft: 8, fontWeight: 400, color: 'var(--text-warning)' }}>(not used by the export)</span>}
            </div>
            <input
              style={{ width: 110, fontFamily: 'monospace' }}
              maxLength={7}
              placeholder="no code"
              value={drafts[item.name] ?? item.code ?? ''}
              onChange={(e) => setDrafts((d) => ({ ...d, [item.name]: e.target.value.slice(0, 7) }))}
              onBlur={() => save(item)}
            />
            {!item.fixed && <button className="danger" onClick={() => remove(item)}>Delete</button>}
          </div>
        </div>
      ))}
    </div>
  );
}

const CHANGE_TABLE_LABELS = { syllabus_items: 'LOFT Package item', ground_school_items: 'Ground school item' };
const CHANGE_ACTION_LABELS = { CREATE: 'Add', UPDATE: 'Update', DELETE: 'Delete' };

// Curriculum edits made by anyone other than HOTC (e.g. the Cabin Attendant
// Manager) queue here instead of applying immediately - see
// backend/src/lib/approvals.js. Only HOTC/Alternate can see or act on this
// (mirrors content-changes.js's own gating).
function PendingApprovalsSection() {
  const [changes, setChanges] = useState([]);
  const [error, setError] = useState(null);

  function load() {
    api.get('/api/content-changes').then(setChanges).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function approve(id) {
    setError(null);
    try { await api.post(`/api/content-changes/${id}/approve`); load(); }
    catch (err) { setError(err.message); }
  }

  async function reject(id) {
    setError(null);
    try { await api.post(`/api/content-changes/${id}/reject`); load(); }
    catch (err) { setError(err.message); }
  }

  return (
    <div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 10 }}>
        Curriculum changes submitted by someone other than HOTC wait here until reviewed - approving applies the change, rejecting discards it.
      </div>
      {error && <div className="error-text">{error}</div>}
      {changes.length === 0 && (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-secondary)' }}>Nothing awaiting approval.</div>
      )}
      {changes.map((c) => (
        <div key={c.id} className="card">
          <div style={{ fontWeight: 500 }}>
            {CHANGE_ACTION_LABELS[c.action]} - {CHANGE_TABLE_LABELS[c.tableName] || c.tableName}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '4px 0' }}>{c.summary}</div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 8 }}>
            Submitted by {c.createdByName} · {new Date(c.createdAt).toLocaleString()}
          </div>
          {c.action !== 'DELETE' && c.proposedData && (
            <pre style={{ fontSize: 11, background: 'var(--surface-2)', padding: 8, borderRadius: 6, overflowX: 'auto' }}>
              {JSON.stringify(c.proposedData, null, 2)}
            </pre>
          )}
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="primary" onClick={() => approve(c.id)}>Approve</button>
            <button className="danger" onClick={() => reject(c.id)}>Reject</button>
          </div>
        </div>
      ))}
    </div>
  );
}

// Login banner telling HOTC/Alternate a curriculum change (e.g. from the
// Cabin Attendant Manager) is waiting on their review - mirrors
// MeetingMinutes.jsx's own MeetingMinutesAlert pattern.
export function ContentApprovalAlert() {
  const { user } = useAuth();
  const [count, setCount] = useState(0);
  const navigate = useNavigate();
  const canReview = user.role === 'HOTC' || user.role === 'ALTERNATE';

  useEffect(() => {
    if (!canReview) return;
    api.get('/api/content-changes').then((rows) => setCount(rows.length)).catch(() => {});
  }, [canReview]);

  if (!canReview || count === 0) return null;

  return (
    <div
      className="card row"
      style={{ background: 'var(--bg-warning)', color: 'var(--text-warning)', marginBottom: '1rem', cursor: 'pointer' }}
      onClick={() => navigate('/syllabus?tab=approvals')}
    >
      <div style={{ flex: 1, fontSize: 13 }}>
        {count} curriculum change{count === 1 ? '' : 's'} awaiting your approval.
      </div>
    </div>
  );
}

// Single home for all course/form/survey editing: Syllabus curriculum,
// Ground School courses/exams, check form item lists, the competency
// catalog, and the Continuous Improvement survey question bank. Survey
// Questions is HOTC/HOFO only (mirrors the Continuous Improvement
// analytics tab's own gating) even though the page itself is reachable by
// Flight Ops Admin too. Cabin Attendant Manager only gets Ground School and
// LOFT Package (cabin attendant fleet only, see those sections) - Check
// Forms/Competencies/Survey Questions stay out of scope for that role.
export function SyllabusAdmin() {
  const { user } = useAuth();
  const canManageSurveyQuestions = CONTINUOUS_IMPROVEMENT_ROLES.includes(user.role);
  const isCaManager = user.role === 'CA_MANAGER';
  // Alternate mirrors HOTC everywhere else in the app (see
  // lib/approvals.js) - it gets the same review access here.
  const canReviewChanges = user.role === 'HOTC' || user.role === 'ALTERNATE';
  const [searchParams] = useSearchParams();
  // Lets ContentApprovalAlert's login banner land straight on the Pending
  // Approvals tab (?tab=approvals) instead of just the page default.
  const [tab, setTab] = useState(searchParams.get('tab') === 'approvals' && canReviewChanges ? 'approvals' : 'syllabus');

  const tabs = isCaManager
    ? [
      { key: 'syllabi', label: 'Manage Syllabi' },
      { key: 'ground-school', label: 'Ground School' },
      { key: 'syllabus', label: 'LOFT Package' },
    ]
    : [
      { key: 'syllabi', label: 'Manage Syllabi' },
      { key: 'ground-school', label: 'Ground School' },
      { key: 'syllabus', label: 'LOFT Package' },
      { key: 'check-forms', label: 'Check Forms' },
      { key: 'competencies', label: 'Competencies' },
      { key: 'certificates', label: 'Certificate Checklist' },
      { key: 'documents', label: 'Documents' },
      ...(canReviewChanges ? [{ key: 'approvals', label: 'Pending Approvals' }] : []),
      ...(canManageSurveyQuestions ? [{ key: 'survey', label: 'Survey Questions' }] : []),
    ];

  return (
    <div>
      <TabBar tabs={tabs} active={tab} onSelect={setTab} />
      {tab === 'syllabi' && <SyllabiSection />}
      {tab === 'syllabus' && <SyllabusItemsSection />}
      {tab === 'ground-school' && <GroundSchoolAdminSection />}
      {tab === 'check-forms' && !isCaManager && (
        <>
          <CheckFormItemsSection />
          <InstructorReferenceDocsSection />
        </>
      )}
      {tab === 'competencies' && !isCaManager && (
        <>
          <CompetencyTypesSection />
          <RecurrentCheckCodes />
        </>
      )}
      {tab === 'certificates' && !isCaManager && <CertificateChecklistSection />}
      {tab === 'documents' && !isCaManager && (
        <>
          <DocumentNamesSection />
          <PersonalDevelopmentTopicsSection />
        </>
      )}
      {tab === 'approvals' && canReviewChanges && <PendingApprovalsSection />}
      {tab === 'survey' && canManageSurveyQuestions && <SurveyQuestionsSection />}
    </div>
  );
}
