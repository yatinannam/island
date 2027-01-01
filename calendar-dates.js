// Date rules for the calendar. A date is its ISO key ('2027-01-01') everywhere: in the
// file, over IPC and on the page. Sums use UTC, so no day is skipped or doubled when
// the clocks change; only `today` looks at the local time.
//
// No DOM here. Loaded as a plain script (window.calendarDates) and by Node (calendar.js, tests).

(function (root) {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const CELLS = 42; // six weeks: every month fits, and the grid never changes height

  const pad = (n, w) => String(n).padStart(w, '0');
  const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);

  // month: 1-12
  const dateKey = (year, month, day) => `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
  const parts = (key) => key.split('-').map(Number);
  const toMs = (key) => Date.parse(`${key}T00:00:00Z`);

  // A real date written as YYYY-MM-DD ('2027-02-29' is not one).
  function isDate(key) {
    if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
    const ms = toMs(key);
    return Number.isFinite(ms) && fromMs(ms) === key;
  }

  const today = (now = new Date()) => dateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
  const addDays = (key, n) => fromMs(toMs(key) + n * DAY_MS);
  const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

  // { year, month } n months later (earlier when negative), within the years a key can hold.
  function addMonths({ year, month }, n) {
    const i = Math.max(1000 * 12, Math.min(9998 * 12 + 11, year * 12 + month - 1 + n));
    return { year: Math.floor(i / 12), month: (i % 12) + 1 };
  }

  // The 42 dates a month's grid shows, from the last `firstDay` (1 = Monday ... 7 =
  // Sunday, as Intl counts) on or before the 1st.
  function monthGrid(year, month, firstDay = 7) {
    const first = dateKey(year, month, 1);
    const weekday = new Date(toMs(first)).getUTCDay(); // 0 = Sunday
    const before = (weekday - firstDay + 7) % 7;
    return Array.from({ length: CELLS }, (_, i) => addDays(first, i - before));
  }

  const api = { dateKey, parts, isDate, today, addDays, addMonths, daysInMonth, monthGrid };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.calendarDates = api;
})(typeof window !== 'undefined' ? window : globalThis);
