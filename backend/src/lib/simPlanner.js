// Suggested simulator dates for IPC and PC visits (the Training Coordinator).
// Pure date logic: no database, so every rule here can be tested directly.
// All dates are plain calendar days, 'YYYY-MM-DD'.
//
// The operator's rules:
//  - Two proficiency checks within any 365 days, never more than 8 months apart.
//    An IPC visit also counts as a proficiency check (CASR 121.575).
//  - An IPC is valid to the end of the month, 12 months on. Done up to 3 months
//    early, it keeps that month (CASR 61.880).
//  - Whichever runs out first is the latest date. Never suggest later than it.
//  - Two pilots a visit, same aircraft type: Captain with First Officer. Two of
//    the same rank only when there is no other partner, and alone as a last
//    resort. A Training Captain, Check Captain or Examiner can sit in either seat.
//  - A pilot may be suggested up to 2 months early to get a partner, but an IPC
//    never so early that it loses its expiry month.
//  - One pair per aircraft type in the sim on any day; types can overlap.
//  - A visit is 2 days and the check is flown on the second.
//  - Pilots in training are planned like everyone else, as they may be checked to
//    line before their next one is due. Their PC is aimed at 6 months after the
//    IPC and never later than 8 months after the last check.
//  - A pilot in training with no check on record gets their first IPC/PC, on or
//    after the date entered for them.
//  - Someone left out gets no suggestions and is nobody's partner. Dates already
//    booked for them still show, as the sim is taken.
//  - Someone leaving gets only what falls due by their last day, and nothing
//    once that day has passed.

const DAY_MS = 24 * 60 * 60 * 1000;
const HORIZON_MONTHS = 12;
const EARLY_MONTHS = 2;
const IPC_WINDOW_MONTHS = 3;
// Two records within this many days are the same sim visit recorded twice (an
// imported date and the form for it can differ by a day or so).
const SAME_VISIT_DAYS = 14;

const SIM_FLEETS = ['DASH_8', 'FOKKER_100', 'METRO_23'];

const toMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
const toIso = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso, n) => toIso(toMs(iso) + n * DAY_MS);
const diffDays = (a, b) => Math.round((toMs(a) - toMs(b)) / DAY_MS);
const weekday = (iso) => new Date(toMs(iso)).getUTCDay(); // 0 Sunday .. 6 Saturday
const minDate = (...d) => d.filter(Boolean).sort()[0];
const maxDate = (...d) => d.filter(Boolean).sort().pop();

// Calendar months, staying within the target month (31 Jan + 1 -> 28 Feb).
function addMonths(iso, months) {
  const [y, m, d] = iso.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

function endOfMonth(iso) {
  const [y, m] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

// The IPC's new "valid to" after one flown on checkDate.
function nextIpcValidTo(validTo, checkDate) {
  const keepsMonth = validTo && checkDate >= addMonths(validTo, -IPC_WINDOW_MONTHS) && checkDate <= validTo;
  return endOfMonth(addMonths(keepsMonth ? endOfMonth(validTo) : checkDate, 12));
}

// Oldest first, with records of the same visit joined (taking the later date).
function mergeEvents(records) {
  const sorted = records.filter((r) => r && r.date).slice().sort((a, b) => a.date.localeCompare(b.date));
  const events = [];
  for (const r of sorted) {
    const previous = events[events.length - 1];
    if (previous && diffDays(r.date, previous.date) <= SAME_VISIT_DAYS) {
      previous.date = r.date;
      previous.ipc = previous.ipc || !!r.ipc;
    } else {
      events.push({ date: r.date, ipc: !!r.ipc });
    }
  }
  return events;
}

// What the IPC "valid to" is, from what has been entered (stored, with the IPC
// date it was entered against) and the IPC history. needsConfirm marks a date
// worked out from an IPC done since the tab came into use that nobody has
// checked yet.
function resolveIpcValidTo({ events, stored, basis, confirmFrom }) {
  const ipcDates = events.filter((e) => e.ipc).map((e) => e.date);
  const lastIpc = ipcDates[ipcDates.length - 1] || null;
  if (stored && (!lastIpc || (basis && Math.abs(diffDays(basis, lastIpc)) <= SAME_VISIT_DAYS))) {
    return { validTo: stored, needsConfirm: false, lastIpc, entered: true };
  }
  if (!lastIpc) return { validTo: null, needsConfirm: false, lastIpc, entered: false };

  // Carry an earlier entry forward through any IPCs since; otherwise work from
  // the whole history, which already shows any early renewal it contains.
  const carry = stored && basis && basis < lastIpc;
  let validTo = carry ? stored : null;
  for (const date of ipcDates) {
    if (carry && diffDays(date, basis) <= SAME_VISIT_DAYS) continue;
    validTo = nextIpcValidTo(validTo, date);
  }
  return { validTo, needsConfirm: carry || (!!confirmFrom && lastIpc >= confirmFrom), lastIpc, entered: false };
}

// The latest day the next proficiency check can be flown.
function latestProficiencyDate(events) {
  const last = events[events.length - 1];
  const before = events[events.length - 2];
  if (!last) return null;
  return minDate(addMonths(last.date, 8), before ? addDays(before.date, 365) : null);
}

// The pilot's next required visit, or null if there is nothing to schedule.
function nextNeed(state, today) {
  const tomorrow = addDays(today, 1);
  const last = state.events[state.events.length - 1];
  const afterLast = last ? maxDate(tomorrow, addDays(last.date, 1)) : tomorrow;
  const pcLatest = latestProficiencyDate(state.events);

  if (!last) {
    // A first IPC: there is nothing to count from, so it waits for a date. The
    // latest date is only how far ahead to look, so it isn't shown (soft).
    if (!state.training || !state.readyFrom) return null;
    const notBefore = maxDate(afterLast, state.readyFrom);
    const latest = addMonths(maxDate(state.readyFrom, today), EARLY_MONTHS);
    return { kind: 'IPC', earliest: notBefore, latest, notBefore, preferEarliest: true, soft: true };
  }

  const { validTo } = state;
  const windowOpens = validTo ? addMonths(validTo, -IPC_WINDOW_MONTHS) : null;
  const isIpc = !validTo || pcLatest >= windowOpens;
  const latest = isIpc ? minDate(pcLatest, validTo) : pcLatest;
  let earliest = addMonths(latest, -EARLY_MONTHS);
  if (isIpc && windowOpens) earliest = maxDate(earliest, windowOpens);
  let preferEarliest = false;
  const lastIpc = state.events.filter((e) => e.ipc).pop()?.date;
  if (state.training && !isIpc && lastIpc && addMonths(lastIpc, 6) <= latest) {
    earliest = addMonths(lastIpc, 6);
    preferEarliest = true;
  }
  return { kind: isIpc ? 'IPC' : 'PC', earliest, latest, notBefore: afterLast, preferEarliest };
}

function applyVisit(state, date, kind) {
  state.events.push({ date, ipc: kind === 'IPC' });
  state.events.sort((a, b) => a.date.localeCompare(b.date));
  if (kind === 'IPC') state.validTo = nextIpcValidTo(state.validTo, date);
}

// Which weekday patterns a type's two sim days can take, most usual first.
// offset = days from day 1 to day 2.
const CONSECUTIVE_WEEKDAYS = [1, 2, 3, 4].map((day1) => ({ day1, offset: 1 }));
const PATTERNS = {
  DASH_8: { usual: [[{ day1: 1, offset: 1 }]], other: CONSECUTIVE_WEEKDAYS },
  // Perth sim, flown separately on the quieter days: Monday then the next Monday
  // for preference, otherwise another Monday/Friday combination within a week.
  FOKKER_100: {
    usual: [[{ day1: 1, offset: 7 }], [{ day1: 1, offset: 4 }, { day1: 5, offset: 3 }, { day1: 5, offset: 7 }]],
    other: CONSECUTIVE_WEEKDAYS,
  },
  METRO_23: { usual: [[0, 1, 2, 3, 4, 5, 6].map((day1) => ({ day1, offset: 1 }))], other: [] },
};

// Day 1 to show for a date already booked on a profile (taken as day 2).
const usualDay1 = (fleet, day2) => addDays(day2, fleet === 'FOKKER_100' ? -7 : -1);

// A free pair of sim days with the check (day 2) between from and to, and day 1
// no earlier than notBefore. Latest first unless preferEarliest.
function findSlot({ fleet, busy, from, to, notBefore, preferEarliest, allowOtherDays }) {
  if (from > to) return null;
  const tiers = PATTERNS[fleet].usual.map((patterns) => ({ patterns, unusual: false }));
  if (allowOtherDays && PATTERNS[fleet].other.length) tiers.push({ patterns: PATTERNS[fleet].other, unusual: true });
  const span = diffDays(to, from);
  for (const tier of tiers) {
    for (let i = 0; i <= span; i += 1) {
      const day2 = preferEarliest ? addDays(from, i) : addDays(to, -i);
      for (const { day1: wanted, offset } of tier.patterns) {
        const day1 = addDays(day2, -offset);
        if (weekday(day1) !== wanted || day1 < notBefore) continue;
        if (busy.has(day1) || busy.has(day2)) continue;
        return { day1, day2, unusual: tier.unusual };
      }
    }
  }
  return null;
}

const compatible = (a, b) => a.rank !== b.rank || a.eitherSeat || b.eitherSeat;

function visitPilot(state, kind, latest, day2) {
  return {
    crewMemberId: state.id,
    name: state.name,
    rank: state.rank,
    eitherSeat: !!state.eitherSeat,
    training: !!state.training,
    kind,
    latest: latest || null,
    daysEarly: latest ? diffDays(latest, day2) : null,
    late: !!latest && day2 > latest,
    afterLastDay: !!state.lastDay && day2 > state.lastDay,
  };
}

function pairingFlags(states) {
  if (states.length < 2) return ['NO_PARTNER'];
  return compatible(states[0], states[1]) ? [] : ['SAME_RANK'];
}

// An accepted visit is replaced for a pilot once a different date near it has
// been entered on their profile. Saving a visit puts day 2 on the profile, so
// that date being there means it still stands.
function replacedOnProfile(planned, day2, today) {
  const near = (planned || []).filter((d) => d.date >= today && Math.abs(diffDays(d.date, day2)) <= 92);
  return near.length > 0 && !near.some((d) => d.date === day2);
}

// Counts any booked dates that satisfy the pilot's next visit. A booking more
// than 2 months after the latest date can't be that visit, so one is suggested
// in front of it.
function settleFixed(state, today) {
  while (state.fixed.length) {
    const next = state.fixed[0];
    const need = nextNeed(state, today);
    if (need && next.date > addMonths(need.latest, EARLY_MONTHS)) return;
    state.fixed.shift();
    next.entry.pilots.push(visitPilot(state, next.kind, need?.soft ? null : need?.latest, next.date));
    next.entry.states.push(state);
    applyVisit(state, next.date, next.kind);
  }
}

/**
 * pilots:   { id, name, fleet, rank, eitherSeat, training, readyFrom, events,
 *             validTo, planned: [{ date, kind }] }
 * accepted: { id, fleet, day1, day2, pilots: [{ crewMemberId, kind }] }
 * Returns { visits, attention }.
 */
function planSimVisits({ today, pilots, accepted = [] }) {
  const horizon = addMonths(today, HORIZON_MONTHS);
  const busy = Object.fromEntries(SIM_FLEETS.map((f) => [f, new Set()]));
  const states = pilots
    .filter((p) => SIM_FLEETS.includes(p.fleet))
    .map((p) => ({ ...p, events: p.events.map((e) => ({ ...e })), fixed: [], covered: new Set(), stopped: !!p.excluded || (!!p.lastDay && p.lastDay < today) }));
  const byId = new Map(states.map((s) => [s.id, s]));
  const fixedEntries = [];
  const visits = [];
  const attention = [];

  const addFixed = (entry) => {
    fixedEntries.push(entry);
    busy[entry.fleet].add(entry.day1);
    busy[entry.fleet].add(entry.day2);
  };

  // Accepted visits still to come. A date entered on the pilot's own profile is
  // the real booking, so a different one within 3 months replaces the accepted
  // date. The same date is the visit itself and is not counted twice.
  for (const a of accepted) {
    if (a.day2 < today || !busy[a.fleet]) continue;
    const entry = { id: a.id, source: 'accepted', fleet: a.fleet, day1: a.day1, day2: a.day2, pilots: [], states: [] };
    let kept = 0;
    for (const p of a.pilots) {
      const state = byId.get(p.crewMemberId);
      if (!state) continue;
      if (replacedOnProfile(state.planned, a.day2, today)) continue;
      if (state.events.some((e) => Math.abs(diffDays(e.date, a.day2)) <= SAME_VISIT_DAYS)) continue;
      state.fixed.push({ date: a.day2, kind: p.kind, entry });
      state.covered.add(a.day2);
      kept += 1;
    }
    // Nobody left in it (booked on profiles, or already flown): it drops away.
    if (kept) addFixed(entry);
  }

  // Planned dates on crew profiles, two pilots of a type on one day being a pair.
  const plannedEntries = new Map();
  for (const state of states) {
    const byDate = new Map();
    for (const d of state.planned || []) {
      if (d.date < today || state.covered.has(d.date)) continue;
      byDate.set(d.date, d.kind === 'IPC' || byDate.get(d.date) === 'IPC' ? 'IPC' : 'PC');
    }
    for (const [date, kind] of byDate) {
      const key = `${state.fleet}|${date}`;
      if (!plannedEntries.has(key)) {
        const entry = { id: null, source: 'planned', fleet: state.fleet, day1: usualDay1(state.fleet, date), day2: date, pilots: [], states: [] };
        plannedEntries.set(key, entry);
        addFixed(entry);
      }
      state.fixed.push({ date, kind, entry: plannedEntries.get(key) });
    }
  }
  for (const state of states) {
    state.fixed.sort((a, b) => a.date.localeCompare(b.date));
    settleFixed(state, today);
  }

  const stop = (state, reason, need) => {
    state.stopped = true;
    attention.push({ crewMemberId: state.id, name: state.name, fleet: state.fleet, reason, kind: need.kind, latest: need.latest });
  };

  for (let guard = 0; guard < 5000; guard += 1) {
    const needs = states
      .filter((s) => !s.stopped)
      .map((s) => ({ state: s, need: nextNeed(s, today) }))
      .filter((n) => n.need && !(n.state.lastDay && n.need.latest > n.state.lastDay));
    const due = needs
      .filter((n) => n.need.latest <= horizon)
      .sort((a, b) => a.need.latest.localeCompare(b.need.latest) || a.state.name.localeCompare(b.state.name));
    if (!due.length) break;

    const { state, need } = due[0];
    if (need.latest < today) { stop(state, 'OVERDUE', need); continue; }

    const { fleet } = state;
    const slotFor = (from, to, notBefore, allowOtherDays) => findSlot({
      fleet, busy: busy[fleet], from, to, notBefore, preferEarliest: need.preferEarliest, allowOtherDays,
    });
    const ownSlot = slotFor(maxDate(need.earliest, need.notBefore), need.latest, need.notBefore, false);

    const candidates = needs
      .filter((c) => c.state !== state && c.state.fleet === fleet && c.need.latest > today)
      .sort((a, b) => Number(!compatible(state, a.state)) - Number(!compatible(state, b.state))
        || a.need.latest.localeCompare(b.need.latest)
        || a.state.name.localeCompare(b.state.name));

    let partner = null;
    let slot = null;
    for (const c of candidates) {
      const notBefore = maxDate(need.notBefore, c.need.notBefore);
      slot = slotFor(maxDate(need.earliest, c.need.earliest, notBefore), minDate(need.latest, c.need.latest), notBefore, !ownSlot);
      if (slot) { partner = c; break; }
    }
    if (!slot) slot = ownSlot || slotFor(maxDate(need.earliest, need.notBefore), need.latest, need.notBefore, true);
    if (!slot) { stop(state, 'NO_SLOT', need); continue; }

    const members = partner ? [{ state, need }, partner] : [{ state, need }];
    busy[fleet].add(slot.day1);
    busy[fleet].add(slot.day2);
    visits.push({
      id: null,
      source: 'suggested',
      fleet,
      day1: slot.day1,
      day2: slot.day2,
      pilots: members.map((m) => visitPilot(m.state, m.need.kind, m.need.soft ? null : m.need.latest, slot.day2)),
      flags: [...pairingFlags(members.map((m) => m.state)), ...(slot.unusual ? ['UNUSUAL_DAYS'] : [])],
    });
    for (const m of members) {
      applyVisit(m.state, slot.day2, m.need.kind);
      settleFixed(m.state, today);
    }
  }

  // Booked dates not reached above (further out than a visit still to be
  // suggested, or after an overdue one) are still shown.
  for (const state of states) {
    for (const f of state.fixed) {
      f.entry.pilots.push(visitPilot(state, f.kind, null, f.date));
      f.entry.states.push(state);
    }
  }
  for (const { states: members, ...entry } of fixedEntries) {
    if (entry.pilots.length) visits.push({ ...entry, flags: pairingFlags(members) });
  }
  visits.sort((a, b) => a.day1.localeCompare(b.day1) || SIM_FLEETS.indexOf(a.fleet) - SIM_FLEETS.indexOf(b.fleet));
  attention.sort((a, b) => a.latest.localeCompare(b.latest) || a.name.localeCompare(b.name));
  return { visits, attention };
}

module.exports = {
  SIM_FLEETS, addDays, addMonths, endOfMonth, nextIpcValidTo, mergeEvents, resolveIpcValidTo, latestProficiencyDate, nextNeed, replacedOnProfile, planSimVisits,
};
