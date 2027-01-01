// The calendar under the island: a month, and the selected date's note and tasks. Main
// (calendar.js) keeps the data; this draws it and sends each change.
// Loaded after island.html's own script, whose globals it uses ($, body, kick, calEl,
// reportShape) and whose `calendar` it fills in, and after calendar-dates.js.
(() => {
  const D = window.calendarDates;
  const NOTE_MS = 400;              // a pause this long in the typing saves the note
  const KEEP_DATE_MS = 60 * 1000;   // opened again this soon: still on the same date
  const X = '<svg viewBox="0 0 10 10"><path d="M2 2l6 6M8 2 2 8"/></svg>';
  const TICK = '<svg viewBox="0 0 12 12"><path d="M2.5 6.2 5 8.6l4.5-5"/></svg>';
  const EMPTY = { note: '', tasks: [] };
  const note = $('calNote'), list = $('calTasks'), btn = $('calBtn');

  // The week starts where Windows' region says (1 = Monday ... 7 = Sunday).
  const firstDay = (() => {
    try { return new Intl.Locale(navigator.language).getWeekInfo().firstDay; } catch { return 7; }
  })();
  const text = (key, options) => new Date(`${key}T00:00:00Z`).toLocaleDateString([], { ...options, timeZone: 'UTC' });

  let today = D.today();
  let selected = today;
  let month = monthOf(today);       // the one shown: { year, month }
  let grid = [];                    // its 42 dates
  const days = new Map();           // date -> { note, tasks }: what was read or changed so far
  let closedAt = -Infinity;

  function monthOf(key) {
    const [year, m] = D.parts(key);
    return { year, month: m };
  }

  // ===== The month =====
  // 42 buttons made once; showing another month only changes them.
  const cells = Array.from({ length: 42 }, () => {
    const b = document.createElement('button');
    b.append(document.createElement('span'));
    $('calDays').append(b);
    return b;
  });
  for (const key of D.monthGrid(2027, 1, firstDay).slice(0, 7)) {
    const d = document.createElement('span');
    d.textContent = text(key, { weekday: 'narrow' });
    $('calWeek').append(d);
  }

  function renderMonth() {
    $('calTitle').textContent = text(D.dateKey(month.year, month.month, 1), { month: 'long', year: 'numeric' });
    // One date takes the Tab key; the arrows move from there.
    const stop = grid.includes(selected) ? selected : D.dateKey(month.year, month.month, 1);
    grid.forEach((key, i) => {
      const b = cells[i], e = days.get(key), [, m, day] = D.parts(key);
      b.firstElementChild.textContent = day;
      b.classList.toggle('other', m !== month.month);
      b.classList.toggle('today', key === today);
      b.classList.toggle('sel', key === selected);
      b.classList.toggle('has', !!e);
      b.tabIndex = key === stop ? 0 : -1;
      b.setAttribute('aria-pressed', String(key === selected));
      b.setAttribute('aria-label', text(key, { weekday: 'long', month: 'long', day: 'numeric' }) + (e ? ', has notes or tasks' : ''));
    });
  }

  // Shows a month: what is known of it at once, then what main has.
  function showMonth(m) {
    month = m;
    grid = D.monthGrid(m.year, m.month, firstDay);
    renderMonth();
    const shown = grid;
    window.island.calendarRange(shown[0], shown[41]).then((got) => {
      if (!got) return;
      for (const key of shown) {
        if (key === noteFor || busy.has(key)) continue; // newer here than what main had when asked
        if (got[key]) days.set(key, got[key]); else days.delete(key);
      }
      if (shown !== grid) return;
      renderMonth();
      if (shown.includes(selected)) renderDay();
    });
  }

  function select(key) {
    saveNote();
    if (key !== selected) disarm();
    selected = key;
    const m = monthOf(key);
    if (m.year !== month.year || m.month !== month.month) showMonth(m);
    else renderMonth();
    renderDay();
  }

  const turn = (n) => showMonth(D.addMonths(month, n));
  $('calPrev').addEventListener('click', () => turn(-1));
  $('calNext').addEventListener('click', () => turn(1));
  $('calToday').addEventListener('click', () => { today = D.today(); select(today); });
  $('calDays').addEventListener('click', (e) => {
    const i = cells.indexOf(e.target.closest('button'));
    if (i >= 0) select(grid[i]);
  });
  $('calDays').addEventListener('keydown', (e) => {
    const from = grid[cells.indexOf(e.target.closest('button'))];
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!from || e.ctrlKey || e.altKey) return;
    if (step) {
      const to = D.addDays(from, step);
      if (D.isDate(to)) select(to);
    } else if (e.key === 'PageUp' || e.key === 'PageDown') turn(e.key === 'PageUp' ? -1 : 1);
    else return;
    e.preventDefault();
    focusDay();
  });
  const focusDay = () => cells.find((b) => b.tabIndex === 0).focus({ preventScroll: true });

  // ===== The selected date =====

  function renderDay() {
    const e = days.get(selected) || EMPTY;
    const sameYear = selected.slice(0, 4) === today.slice(0, 4);
    $('calDate').textContent = text(selected, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
    // Not while it is typed in: what main has can be a few letters behind.
    if (noteFor !== selected && note.value !== e.note) note.value = e.note;
    $('calClear').hidden = !note.value;
    renderTasks(e.tasks);
  }

  // Rows are kept and changed in place, so an answer from main never takes the focus
  // from a task being edited. The order never changes: new ones come last.
  const rows = new Map(); // task id -> { row, input }

  function renderTasks(tasks) {
    for (const [id, r] of rows) if (!tasks.some((t) => t.id === id)) { r.row.remove(); rows.delete(id); }
    for (const t of tasks) {
      if (!rows.has(t.id)) rows.set(t.id, buildTask(selected, t.id));
      const { row, tick, input } = rows.get(t.id);
      if (!row.isConnected) list.append(row);
      row.classList.toggle('done', t.completed);
      tick.setAttribute('aria-checked', String(t.completed));
      tick.setAttribute('aria-label', t.text);
      if (document.activeElement !== input) input.value = input.title = t.text;
    }
    const done = tasks.filter((t) => t.completed).length, left = tasks.length - done;
    $('calCount').textContent = !tasks.length ? '' : !left ? 'all done' : done ? `${done} done · ${left} left` : `${left} left`;
  }

  function buildTask(date, id) {
    const row = document.createElement('div');
    row.className = 'cal-task';
    const tick = document.createElement('button');
    tick.className = 'tick';
    tick.setAttribute('role', 'checkbox');
    tick.innerHTML = TICK;
    const input = document.createElement('input'); // the text itself: click it to change it
    input.maxLength = $('calNew').maxLength;
    input.spellcheck = false;
    input.setAttribute('aria-label', 'Task');
    const x = document.createElement('button');
    x.className = 'x';
    x.title = 'Delete task';
    x.innerHTML = X;
    row.append(tick, input, x);
    const stored = () => ((days.get(date) || EMPTY).tasks.find((t) => t.id === id) || {});
    tick.addEventListener('click', () => send(date, window.island.calendarTaskSet(date, id, { completed: !row.classList.contains('done') })));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) input.blur(); });
    input.addEventListener('change', () => {
      if (input.value.trim()) send(date, window.island.calendarTaskSet(date, id, { text: input.value }));
      else input.value = stored().text || ''; // emptied: the x deletes it
    });
    x.addEventListener('click', () => send(date, window.island.calendarTaskRemove(date, id)));
    return { row, tick, input };
  }

  // A change is on its way: its answer is the date as main has it now. Answers come in
  // the order they were asked for, and until the last one a date isn't read over.
  const busy = new Map(); // date -> changes not answered yet
  async function send(date, asked) {
    busy.set(date, (busy.get(date) || 0) + 1);
    const entry = await asked.catch(() => null);
    const n = busy.get(date) - 1;
    if (n) busy.set(date, n); else busy.delete(date);
    if (!entry) return false; // not stored: what was typed stays on show
    if (date === noteFor) entry.note = note.value; // typed since
    if (entry.note || entry.tasks.length) days.set(date, entry); else days.delete(date);
    renderMonth();
    if (date === selected) renderDay();
    return true;
  }

  $('calAdd').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('calNew'), value = input.value;
    if (!value.trim()) return;
    input.value = '';
    send(selected, window.island.calendarTaskAdd(selected, value)).then((ok) => {
      if (!ok && !input.value) input.value = value; // not stored (100 tasks, or the file can't be read)
      else list.scrollTop = list.scrollHeight;
    });
  });

  // ===== The note =====

  let noteFor = null; // the date whose typed note isn't saved yet
  let noteTimer = 0;
  function saveNote() {
    clearTimeout(noteTimer);
    if (!noteFor) return;
    const date = noteFor, value = note.value;
    noteFor = null;
    send(date, window.island.calendarNote(date, value)).then((ok) => {
      if (ok || noteFor || selected !== date || note.value !== value) return;
      noteFor = date; // the file can't be read right now: try again
      noteTimer = setTimeout(saveNote, 5 * NOTE_MS);
    });
  }
  note.addEventListener('input', () => {
    noteFor = selected;
    $('calClear').hidden = !note.value;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(saveNote, NOTE_MS);
  });
  note.addEventListener('blur', saveNote);
  addEventListener('pagehide', saveNote); // quitting right after typing

  // First click arms, the second deletes, like "Clear all" on the shelf.
  let armTimer = 0;
  function disarm() {
    clearTimeout(armTimer);
    armTimer = 0;
    $('calClear').classList.remove('arm');
  }
  $('calClear').addEventListener('click', () => {
    if (!armTimer) {
      $('calClear').classList.add('arm');
      armTimer = setTimeout(disarm, 3000);
      return;
    }
    disarm();
    note.value = '';
    noteFor = selected;
    saveNote();
    $('calClear').hidden = true;
  });
  $('calClear').addEventListener('pointerleave', disarm);

  // ===== Open and close =====

  const isField = (el) => !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT');

  function setOpen(on) {
    if (on === calendar.open) return;
    if (!on && calEl.contains(document.activeElement)) document.activeElement.blur(); // saves what is being edited
    saveNote();
    disarm();
    calendar.open = on;
    calEl.classList.toggle('on', on);
    calEl.inert = !on;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-expanded', String(on));
    reportShape();
    window.island.calendarState(on, false);
    kick();
    if (!on) { closedAt = performance.now(); return; }
    today = D.today();
    if (performance.now() - closedAt > KEEP_DATE_MS) selected = today;
    showMonth(monthOf(selected));
    renderDay();
    focusDay();
  }
  calendar.close = () => setOpen(false);

  btn.addEventListener('click', () => setOpen(!calendar.open));
  // A click anywhere else closes it, and still does what it was for.
  addEventListener('pointerdown', (e) => {
    if (calendar.open && !e.target.closest('#cal, #calBtn')) setOpen(false);
  }, true);
  addEventListener('blur', (e) => { if (e.target === window) setOpen(false); });
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !calendar.open || e.isComposing) return;
    e.preventDefault();
    setOpen(false);
  });
  // While a text field has the focus, main keeps the island open.
  calEl.addEventListener('focusin', (e) => window.island.calendarState(true, isField(e.target)));
  calEl.addEventListener('focusout', () => { if (calendar.open) window.island.calendarState(true, false); });
  // Scrolling in it scrolls the note and the tasks, never the pages.
  calEl.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
})();
