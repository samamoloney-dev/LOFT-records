// A course expires on its completion date plus the period set for it (no
// early-renewal or month-end rules). Pure: dates are 'YYYY-MM-DD'.

const REFRESHER = 'Refresher Training';

// A later completion than this is another course; anything closer is the same
// course having its date corrected.
const SAME_COURSE_DAYS = 180;

const pad = (n) => String(n).padStart(2, '0');

// Days are counted; months and years keep the same day of the month, falling
// back to the month's last day where it has none (31 Jan + 1 month).
function addPeriod(iso, { number, unit }) {
  const [y, m, d] = iso.split('-').map(Number);
  if (unit === 'DAYS') return new Date(Date.UTC(y, m - 1, d + number)).toISOString().slice(0, 10);
  const months = unit === 'YEARS' ? number * 12 : number;
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const year = first.getUTCFullYear();
  const month = first.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(d, lastDay))}`;
}

function describePeriod({ number, unit }) {
  const word = unit.toLowerCase();
  return `${number} ${number === 1 ? word.slice(0, -1) : word}`;
}

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

// Whether `date` records a new course rather than fixing the saved one.
const isNewCourse = (saved, date) => !saved.completed || daysBetween(saved.completed, date) > SAME_COURSE_DAYS;

// type: the competency_types row. saved: { completed, due } as stored now.
// Returns null where the course has no period (its expiry is typed by hand).
function planCourse(type, saved, date) {
  if (!type.valid_number) return null;
  let period = { number: type.valid_number, unit: type.valid_unit };
  let first = null;
  if (type.first_valid_number) {
    const firstPeriod = { number: type.first_valid_number, unit: type.first_valid_unit };
    // The first one if nothing is saved, or if this is a correction to a date
    // that was itself saved as a first one.
    first = (!saved.completed && !saved.due)
      || (!isNewCourse(saved, date) && saved.due === addPeriod(saved.completed, firstPeriod));
    if (first) period = firstPeriod;
  }
  return { due: addPeriod(date, period), period, first };
}

module.exports = { REFRESHER, addPeriod, describePeriod, isNewCourse, planCourse };
