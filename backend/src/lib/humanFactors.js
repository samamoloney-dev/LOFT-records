// Human Factors 1, 2 and 3 are linked: doing any one of them resets all three
// from the day it was done - the one just done is due in 3 years, the next one
// (1 -> 2 -> 3 -> 1) in 1 year and the one after that in 2 years. For example
// HF1 on 20/08/2025 makes HF2 due 20/08/2026, HF3 20/08/2027, HF1 20/08/2028.
// Pure: dates in and out are 'YYYY-MM-DD'.

const NAME = /^human factors\s*-\s*([123])$/i;

// A later date for the same module than this is another course; anything closer
// is the same course having its date corrected.
const SAME_COURSE_DAYS = 180;

// Years until due, by how far the module is after the one just done.
const YEARS_AFTER = [3, 1, 2];

function moduleOf(name) {
  const match = NAME.exec(String(name || '').trim());
  return match ? Number(match[1]) : null;
}

// The same calendar date, years later (29 February falls back to the 28th).
function addYears(iso, years) {
  const [y, m, d] = iso.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${y + years}-${String(m).padStart(2, '0')}-${String(Math.min(d, lastDay)).padStart(2, '0')}`;
}

function daysBetween(from, to) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
}

// modules: { 1: { completed, due }, 2: ..., 3: ... } as saved now, holding only
// the modules this person has. module/date: the completion being entered.
function planHumanFactors(modules, module, date) {
  const numbers = Object.keys(modules).map(Number).sort();

  // The dates follow whichever course was done most recently.
  let latest = { module, date };
  for (const n of numbers) {
    const done = modules[n].completed;
    if (n !== module && done && done > latest.date) latest = { module: n, date: done };
  }

  const dues = {};
  for (const n of numbers) dues[n] = addYears(latest.date, YEARS_AFTER[(n - latest.module + 3) % 3]);

  const previous = modules[module]?.completed;
  const olderThanLatest = latest.module !== module;
  const correction = !!previous && daysBetween(previous, date) <= SAME_COURSE_DAYS;

  // Out of order: a new course that was not the module due next.
  let outOfOrder = null;
  const held = numbers.filter((n) => modules[n].due);
  if (!olderThanLatest && !correction && held.length > 0) {
    const earliest = held.map((n) => modules[n].due).sort()[0];
    const dueNow = held.filter((n) => modules[n].due === earliest);
    if (!dueNow.includes(module)) outOfOrder = { module: dueNow[0], due: earliest };
  }

  return { latest, dues, outOfOrder, olderThanLatest, correction };
}

module.exports = { moduleOf, addYears, planHumanFactors };
