import { useEffect, useRef, useState } from 'react';
import { perthDay, perthToday } from '../lib/localDate';
import { parseDateEntry, isCompleteEntry, formatDateEntry, monthGrid, toIso, MONTH_NAMES } from '../lib/dateEntry';

// A date field with a drop-down calendar, used everywhere a date is entered.
// Type it (day/month/year, e.g. 12/1/26) or pick it from the calendar; either
// way the field then shows it with the month as a word ("12 Jan 2026").
//
// It is used the same way as <input type="date">: value or defaultValue is
// YYYY-MM-DD (a stored timestamp is fine too), and onChange / onBlur receive
// { target: { value } } with YYYY-MM-DD or '' for blank. Two deliberate
// differences, both so a mistake can never be saved quietly:
//   - an entry that cannot be read shows why, and onBlur (where the screens
//     save) is not called, so what was stored stays as it was;
//   - onBlur is only called when the date has actually changed.
// onBlur runs after the screen has re-rendered with the new date, so a save
// handler that reads its own state sees the new value.

// Whatever a screen passes in, as a calendar day ('' if there isn't one).
function asDay(raw) {
  if (!raw) return '';
  const s = String(raw);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return Number.isNaN(Date.parse(s)) ? '' : perthDay(s);
}

export function DateInput({
  value, defaultValue, onChange, onBlur, disabled, required, min, max, style, id, title, className, 'aria-label': ariaLabel,
}) {
  const controlled = value !== undefined;
  const incoming = asDay(controlled ? value : defaultValue);
  const lowest = asDay(min);
  const highest = asDay(max);

  const [text, setText] = useState(() => formatDateEntry(incoming));
  const [error, setError] = useState(null);
  const [view, setView] = useState(null); // { year, month } while the calendar is open
  const [alignRight, setAlignRight] = useState(false);
  const committed = useRef(incoming); // the date the screen currently holds
  const reported = useRef(incoming); // the date onBlur (saving) was last given
  const latest = useRef({});
  latest.current = { onBlur };
  const wrapper = useRef(null);
  const input = useRef(null);

  // The screen changed the date itself (autofill, a reply from the server, a
  // form being reset): show it.
  useEffect(() => {
    if (incoming !== committed.current) {
      committed.current = incoming;
      reported.current = incoming;
      setText(formatDateEntry(incoming));
      setError(null);
    }
  }, [incoming]);

  // Stops a form being submitted while the date shown cannot be read.
  useEffect(() => { input.current?.setCustomValidity(error || ''); }, [error]);

  // Close the calendar on a click anywhere else.
  useEffect(() => {
    if (!view) return undefined;
    const outside = (e) => { if (!wrapper.current?.contains(e.target)) setView(null); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [view]);

  function emit(iso) {
    if (iso === committed.current) return;
    committed.current = iso;
    onChange?.({ target: { value: iso } });
  }

  function limitProblem(iso) {
    if (iso && highest && iso > highest) return `The date can't be after ${formatDateEntry(highest)}.`;
    if (iso && lowest && iso < lowest) return `The date can't be before ${formatDateEntry(lowest)}.`;
    return null;
  }

  function reportIfChanged() {
    if (committed.current === reported.current) return;
    reported.current = committed.current;
    const iso = committed.current;
    setTimeout(() => latest.current.onBlur?.({ target: { value: iso } }), 0);
  }

  // The person has finished with the typed entry.
  function finishTyping() {
    // An untouched field is left alone.
    if (!error && text === formatDateEntry(committed.current)) { reportIfChanged(); return; }
    const parsed = parseDateEntry(text);
    const problem = parsed.error || limitProblem(parsed.iso);
    if (problem) {
      setError(`${problem} Not saved.`);
      // A screen that keeps the date in its own state must not carry on holding
      // the earlier one while something else is showing.
      if (controlled) { emit(''); reported.current = ''; }
      return;
    }
    setError(null);
    setText(formatDateEntry(parsed.iso));
    emit(parsed.iso);
    reportIfChanged();
  }

  function pick(iso) {
    setError(null);
    setText(formatDateEntry(iso));
    setView(null);
    emit(iso);
    reportIfChanged();
  }

  function typed(e) {
    const next = e.target.value;
    setText(next);
    setError(null);
    if (isCompleteEntry(next)) {
      const parsed = parseDateEntry(next);
      if (parsed.iso && !limitProblem(parsed.iso)) emit(parsed.iso);
    }
  }

  function toggleCalendar() {
    if (view) { setView(null); return; }
    const [year, month] = (committed.current || perthToday()).split('-').map(Number);
    const box = wrapper.current?.getBoundingClientRect();
    setAlignRight(!!box && box.left + 300 > window.innerWidth);
    setView({ year, month });
  }

  function step(months) {
    setView((v) => {
      const d = new Date(Date.UTC(v.year, v.month - 1 + months, 1));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
    });
  }

  const today = perthToday();
  const thisYear = Number(today.slice(0, 4));
  const firstYear = Math.min(lowest ? Number(lowest.slice(0, 4)) : thisYear - 15, view?.year ?? thisYear);
  const lastYear = Math.max(highest ? Number(highest.slice(0, 4)) : thisYear + 10, view?.year ?? thisYear);
  // Keeps the cursor where it is while a calendar button is pressed.
  const holdFocus = (e) => e.preventDefault();

  return (
    <span
      ref={wrapper}
      className={`date-input${className ? ` ${className}` : ''}`}
      style={style?.marginTop !== undefined ? { marginTop: style.marginTop } : undefined}
      onKeyDown={(e) => { if (e.key === 'Escape' && view) { setView(null); input.current?.focus(); } }}
    >
      <input
        ref={input}
        id={id}
        title={title}
        aria-label={ariaLabel}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        placeholder="dd/mm/yyyy"
        value={text}
        disabled={disabled}
        required={required}
        aria-invalid={!!error}
        style={{ ...style, marginTop: 0, width: undefined, ...(error ? { borderColor: 'var(--text-danger)' } : null) }}
        onChange={typed}
        onFocus={(e) => e.target.select()}
        // The entry is taken as soon as the typing box is left - including by
        // Tab to the calendar button next to it.
        onBlur={finishTyping}
        // Enter finishes the date rather than submitting a form that has not caught up yet.
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); finishTyping(); } }}
      />
      {!disabled && (
        <button type="button" className="date-input-button" aria-label="Open calendar" aria-expanded={!!view} onMouseDown={holdFocus} onClick={toggleCalendar}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" />
          </svg>
        </button>
      )}
      {error && <span className="date-input-error" role="alert">{error}</span>}
      {view && !disabled && (
        <span className="date-pop" role="dialog" aria-label="Choose a date" style={alignRight ? { right: 0 } : { left: 0 }}>
          <span className="date-pop-head">
            <button type="button" aria-label="Previous month" onMouseDown={holdFocus} onClick={() => step(-1)}>‹</button>
            <select aria-label="Month" value={view.month} onChange={(e) => setView({ ...view, month: Number(e.target.value) })}>
              {MONTH_NAMES.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
            </select>
            <select aria-label="Year" value={view.year} onChange={(e) => setView({ ...view, year: Number(e.target.value) })}>
              {Array.from({ length: lastYear - firstYear + 1 }, (_, i) => firstYear + i).map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
            <button type="button" aria-label="Next month" onMouseDown={holdFocus} onClick={() => step(1)}>›</button>
          </span>
          <span className="date-pop-grid">
            {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => <span key={d} className="date-pop-weekday">{d}</span>)}
            {monthGrid(view.year, view.month).flat().map((day, i) => {
              if (!day) return <span key={`blank-${i}`} />;
              const iso = toIso(view.year, view.month, day);
              const classes = ['date-pop-day', iso === committed.current ? 'selected' : '', iso === today ? 'today' : ''].filter(Boolean).join(' ');
              return (
                <button
                  key={iso} type="button" className={classes} disabled={!!limitProblem(iso)}
                  aria-label={formatDateEntry(iso)} aria-pressed={iso === committed.current}
                  onMouseDown={holdFocus} onClick={() => pick(iso)}
                >{day}</button>
              );
            })}
          </span>
          <span className="date-pop-foot">
            <button type="button" disabled={!!limitProblem(today)} onMouseDown={holdFocus} onClick={() => pick(today)}>Today</button>
            {!required && <button type="button" onMouseDown={holdFocus} onClick={() => pick('')}>Clear</button>}
          </span>
        </span>
      )}
    </span>
  );
}
