// Suggested dates for the ground courses in the Training Coordinator. Pure date
// logic: no database, so every rule here can be tested directly. All dates are
// plain calendar days, 'YYYY-MM-DD'.
//
// The operator's rules:
//  - Emergency Procedures (valid 365 days), 3 Yearly Smoke & Fire and F100 Slide
//    (valid 1095 days). Each counts from the day it is done.
//  - EP: 3 to 8 people, no more than 1 month early. Pilots by aircraft type and
//    cabin attendants separately (a different course), Dash 8 and Fokker 100
//    apart. A cabin attendant on both types attends one of them.
//  - Smoke & Fire: at least 6, pilots and cabin attendants of any type together.
//    F100 Slide: at least 4, Fokker pilots and cabin attendants. Both up to 4
//    months early.
//  - Days: Fokker pilots Monday or Friday; Dash 8 pilots Friday, else Monday;
//    Metro pilots Friday; everyone else Monday or Friday. A Smoke & Fire session
//    with a Metro pilot is on a Friday.
//  - Never after a due date. Too few people still gets a date, marked.
//  - One ground session a day, two only if there is no other day in time.
//  - Someone left out gets no suggestions. Someone leaving gets only what falls
//    due by their last day.

const { addDays, addMonths } = require('./simPlanner');

const MON = 1;
const FRI = 5;
const HORIZON_MONTHS = 12;
// A booked date this long after a due date still counts as that renewal (shown
// as late). Any later and a session is suggested in front of it.
const LATE_BOOKING_DAYS = 60;

const COURSES = {
  emergencyProcedures: { label: 'Emergency Procedures', validDays: 365, earlyMonths: 1, min: 3, max: 8 },
  smokeFireTraining: { label: '3 Yearly Smoke & Fire', validDays: 1095, earlyMonths: 4, min: 6, max: null },
  f100SlideTraining: { label: 'F100 Slide', validDays: 1095, earlyMonths: 4, min: 4, max: null },
};
const COURSE_KEYS = Object.keys(COURSES);

const GROUP_LABELS = {
  PILOT_FOKKER_100: 'Fokker 100 pilots',
  PILOT_DASH_8: 'Dash 8 pilots',
  PILOT_METRO_23: 'Metro 23 pilots',
  CA_DASH_8: 'Dash 8 cabin attendants',
  CA_FOKKER_100: 'Fokker 100 cabin attendants',
  ALL: 'Pilots and cabin attendants',
  F100: 'Fokker 100 pilots and cabin attendants',
};

const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const maxDate = (a, b) => (a > b ? a : b);

const isBothTypes = (p) => p.type === 'CABIN_ATTENDANT' && p.fleets.includes('DASH_8') && p.fleets.includes('FOKKER_100');

// Which session of a course a person belongs to, or null if their profile has no
// aircraft type to tell. Cabin attendants add Fokker to Dash 8, so one on both is
// put with Fokker unless the user chooses otherwise.
function groupFor(person, course) {
  if (course === 'smokeFireTraining') return 'ALL';
  if (course === 'f100SlideTraining') return 'F100';
  if (person.type === 'PILOT') {
    const fleet = ['FOKKER_100', 'DASH_8', 'METRO_23'].find((f) => person.fleets.includes(f));
    return fleet ? `PILOT_${fleet}` : null;
  }
  const fleet = isBothTypes(person)
    ? person.epFleet || 'FOKKER_100'
    : ['DASH_8', 'FOKKER_100'].find((f) => person.fleets.includes(f));
  return fleet ? `CA_${fleet}` : null;
}

// Weekdays a group's sessions run on, in order of preference.
function dayTiers(group) {
  if (group === 'PILOT_DASH_8') return [[FRI], [MON]];
  if (group === 'PILOT_METRO_23') return [[FRI]];
  return [[MON, FRI]];
}

const fridayOnly = (person) => person.type === 'PILOT' && person.fleets.includes('METRO_23');
const canAttendOn = (person, day) => !fridayOnly(person) || weekday(day) === FRI;

/**
 * people:   { id, name, type, fleets, epFleet, excluded, lastDay,
 *             due: { [course]: date|null } (a course they don't need is absent),
 *             planned: { [course]: date } }
 * accepted: { id, course, group, day, people: [{ crewMemberId }] }
 * Returns { sessions, attention }.
 */
function planGroundSessions({ today, people, accepted = [] }) {
  const horizon = addMonths(today, HORIZON_MONTHS);
  const byId = new Map(people.map((p) => [p.id, p]));
  const attention = [];
  const sessions = [];
  const booked = [];
  const busy = new Set();

  const states = new Map();
  for (const person of people) {
    for (const course of COURSE_KEYS) {
      if (!(course in person.due)) continue;
      const gone = !!person.lastDay && person.lastDay < today;
      states.set(`${person.id}|${course}`, {
        person, course, group: groupFor(person, course), due: person.due[course], stopped: person.excluded || gone,
      });
    }
  }

  const entry = (person, course, day, due) => ({
    crewMemberId: person.id,
    name: person.name,
    type: person.type,
    fleets: person.fleets,
    bothTypes: course === 'emergencyProcedures' && isBothTypes(person),
    due: due || null,
    daysEarly: due ? Math.round((Date.parse(due) - Date.parse(day)) / 86400000) : null,
    late: !!due && day > due,
    afterLastDay: !!person.lastDay && day > person.lastDay,
  });

  // A booked date counts as the person's next renewal of that course.
  const book = (session, person) => {
    const state = states.get(`${person.id}|${session.course}`);
    session.people.push(entry(person, session.course, session.day, state?.due));
    if (state && (!state.due || session.day <= addDays(state.due, LATE_BOOKING_DAYS))) {
      state.due = addDays(session.day, COURSES[session.course].validDays);
    }
  };

  const covered = new Set();
  const toBook = [];

  // Accepted sessions still to come. Someone since given a different date on
  // their profile has left the session.
  for (const a of accepted) {
    if (a.day < today || !COURSES[a.course]) continue;
    const members = a.people
      .map((m) => byId.get(m.crewMemberId))
      .filter((p) => p && (!p.planned[a.course] || p.planned[a.course] === a.day));
    if (!members.length) continue;
    const session = { id: a.id, source: 'accepted', course: a.course, group: a.group, day: a.day, people: [] };
    booked.push(session);
    for (const p of members) {
      toBook.push({ session, person: p });
      covered.add(`${p.id}|${a.course}`);
    }
  }

  // Dates typed on profiles, joining an accepted session on the same day.
  for (const person of people) {
    for (const course of COURSE_KEYS) {
      const day = person.planned[course];
      if (!day || day < today || covered.has(`${person.id}|${course}`)) continue;
      const group = groupFor(person, course);
      if (!group) continue;
      let session = booked.find((s) => s.course === course && s.group === group && s.day === day);
      if (!session) {
        session = { id: null, source: 'planned', course, group, day, people: [] };
        booked.push(session);
      }
      toBook.push({ session, person });
    }
  }
  toBook.sort((a, b) => a.session.day.localeCompare(b.session.day) || a.person.name.localeCompare(b.person.name));
  for (const { session, person } of toBook) book(session, person);
  for (const s of booked) {
    s.canAdd = [];
    busy.add(s.day);
  }

  const roomIn = (s) => !COURSES[s.course].max || s.people.length + s.canAdd.length < COURSES[s.course].max;
  const stop = (state, reason) => {
    state.stopped = true;
    attention.push({ crewMemberId: state.person.id, name: state.person.name, course: state.course, reason, due: state.due });
  };

  for (let guard = 0; guard < 20000; guard += 1) {
    const needs = [...states.values()]
      .filter((s) => !s.stopped && s.group && s.due && s.due <= horizon && !(s.person.lastDay && s.due > s.person.lastDay))
      .sort((a, b) => a.due.localeCompare(b.due) || a.person.name.localeCompare(b.person.name));
    if (!needs.length) break;

    const anchor = needs[0];
    const { course, group } = anchor;
    const rules = COURSES[course];
    if (anchor.due < today) { stop(anchor, 'OVERDUE'); continue; }

    const opens = (state) => addMonths(state.due, -rules.earlyMonths);
    const from = maxDate(addDays(today, 1), opens(anchor));
    const advance = (state, day) => { state.due = addDays(day, rules.validDays); };

    // Room in a session already booked: offer that before suggesting another.
    const join = booked
      .filter((s) => s.course === course && s.group === group && s.day >= opens(anchor) && s.day <= anchor.due
        && roomIn(s) && canAttendOn(anchor.person, s.day))
      .sort((a, b) => b.day.localeCompare(a.day))[0];
    if (join) {
      join.canAdd.push(entry(anchor.person, course, join.day, anchor.due));
      advance(anchor, join.day);
      continue;
    }

    const sameSession = needs.filter((s) => s.course === course && s.group === group);
    const attendees = (day) => sameSession
      .filter((s) => day >= opens(s) && day <= s.due && canAttendOn(s.person, day))
      .slice(0, rules.max || undefined);

    // The day that takes the most people, the latest such day on a tie. A day
    // already holding a ground session is used only if there is no other.
    const pick = (shared) => {
      for (const tier of dayTiers(group)) {
        let best = null;
        for (let day = anchor.due; day >= from; day = addDays(day, -1)) {
          if (!tier.includes(weekday(day)) || !canAttendOn(anchor.person, day) || busy.has(day) !== shared) continue;
          const members = attendees(day);
          if (!best || members.length > best.members.length) best = { day, members, shared };
        }
        if (best) return best;
      }
      return null;
    };
    const chosen = pick(false) || pick(true);
    if (!chosen) { stop(anchor, 'NO_DAY'); continue; }

    sessions.push({
      id: null,
      source: 'suggested',
      course,
      group,
      day: chosen.day,
      people: chosen.members.map((s) => entry(s.person, course, chosen.day, s.due)),
      canAdd: [],
      shared: chosen.shared,
    });
    busy.add(chosen.day);
    for (const s of chosen.members) advance(s, chosen.day);
  }

  const all = [...booked, ...sessions].map(({ shared, ...s }) => ({
    ...s,
    flags: [
      ...(s.people.length + s.canAdd.length < COURSES[s.course].min ? ['BELOW_MIN'] : []),
      ...(shared ? ['SHARED_DAY'] : []),
    ],
  }));
  all.sort((a, b) => a.day.localeCompare(b.day) || COURSE_KEYS.indexOf(a.course) - COURSE_KEYS.indexOf(b.course) || a.group.localeCompare(b.group));
  attention.sort((a, b) => a.due.localeCompare(b.due) || a.name.localeCompare(b.name));
  return { sessions: all, attention };
}

module.exports = { COURSES, COURSE_KEYS, GROUP_LABELS, groupFor, isBothTypes, planGroundSessions };
