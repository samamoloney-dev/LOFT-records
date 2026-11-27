// Reading and showing a date a person types - used by components/DateInput.jsx.
//
// Why not the browser's own date box: it fills day, month and year one segment
// at a time, so typing 1 for January followed by the digits of the year could
// turn into December with the wrong year ("12/1/26" became 12/12/...). Here the
// whole entry is read at once, always day/month/year, and a date that cannot be
// read is rejected and said so - never guessed at.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_NAMES = MONTHS.map((m) => m[0].toUpperCase() + m.slice(1));

const pad = (n) => String(n).padStart(2, '0');
export const toIso = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;

function monthFromName(name) {
  const lower = name.toLowerCase();
  const index = MONTHS.findIndex((m) => m.startsWith(lower) || (lower === 'sept' && m === 'september'));
  return index === -1 ? null : index + 1;
}

// "12/1/26", "12.1.2026", "12 1 26", "120126", "12012026", "12 Jan 26" or
// "2026-01-12" -> { iso: '2026-01-12' }. Blank -> { iso: '' }. Anything else ->
// { error: 'why' }.
export function parseDateEntry(text) {
  const s = String(text ?? '').trim();
  if (!s) return { iso: '' };
  let day;
  let month;
  let year;
  let match;
  if ((match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) {
    [, year, month, day] = match;
  } else if ((match = /^(\d{1,2})(?:\s*[/.-]\s*|\s+)(\d{1,2})(?:\s*[/.-]\s*|\s+)(\d+)$/.exec(s))) {
    [, day, month, year] = match;
  } else if ((match = /^(\d{2})(\d{2})(\d{2}|\d{4})$/.exec(s))) {
    [, day, month, year] = match;
  } else if ((match = /^(\d{1,2})(?:st|nd|rd|th)?[\s/.-]*([a-z]{3,})[\s/.-]*(\d+)$/i.exec(s))) {
    [, day, , year] = match;
    month = monthFromName(match[2]);
    if (!month) return { error: `"${match[2]}" is not a month.` };
  } else {
    return { error: 'Enter the date as day/month/year, e.g. 12/1/26.' };
  }
  if (String(year).length !== 2 && String(year).length !== 4) return { error: 'Enter the year as 2 or 4 digits.' };
  const y = String(year).length === 2 ? 2000 + Number(year) : Number(year);
  const m = Number(month);
  const d = Number(day);
  if (y < 1900 || y > 2100) return { error: 'Check the year.' };
  if (m < 1 || m > 12) return { error: `There is no month ${m} - enter day/month/year.` };
  const check = new Date(Date.UTC(y, m - 1, d));
  if (d < 1 || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return { error: `${MONTH_NAMES[m - 1]} ${y} has no day ${d}.` };
  return { iso: toIso(y, m, d) };
}

// True once what has been typed cannot be the start of a longer date - it ends
// in a full four-digit year - so it can be taken straight away while typing.
export function isCompleteEntry(text) {
  const s = String(text ?? '').trim();
  return /^\d{1,2}(?:\s*[/.-]\s*|\s+)\d{1,2}(?:\s*[/.-]\s*|\s+)(19|20)\d{2}$/.test(s) || /^\d{4}(19|20)\d{2}$/.test(s);
}

// '2026-01-12' -> '12 Jan 2026'. The month is written as a word so a mistake
// between day and month is plain to see.
export function formatDateEntry(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${SHORT[m - 1]} ${y}`;
}

// The weeks of one month for the calendar, Monday first; days outside the
// month are null.
export function monthGrid(year, month) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const leading = (first.getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells = [...Array(leading).fill(null), ...Array.from({ length }, (_, i) => i + 1)];
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
