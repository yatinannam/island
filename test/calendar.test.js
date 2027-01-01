// calendar-dates.js (month grid, date keys) and calendar.js (notes and tasks on disk).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dates = require('../calendar-dates');
const { Calendar, MAX_NOTE, MAX_TASK, MAX_TASKS } = require('../calendar');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'island-calendar-'));
const onDisk = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'calendar.json'), 'utf8'));
const reopened = (dir) => { const c = new Calendar(dir); c.load(); return c; };
const D = '2027-01-01', E = '2027-01-02';
const entry = (c, date) => c.range(date, date)[date];
// The store warns on the console about damaged and locked files: expected here.
const quietly = (fn) => { const w = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = w; } };

// ---- dates ---------------------------------------------------------------------

test('month navigation crosses years both ways and stops at the years a key can hold', () => {
  assert.deepStrictEqual(dates.addMonths({ year: 2026, month: 12 }, 1), { year: 2027, month: 1 });
  assert.deepStrictEqual(dates.addMonths({ year: 2027, month: 1 }, -1), { year: 2026, month: 12 });
  assert.deepStrictEqual(dates.addMonths({ year: 2027, month: 3 }, -15), { year: 2025, month: 12 });
  const last = dates.addMonths({ year: 9998, month: 12 }, 5), first = dates.addMonths({ year: 1000, month: 1 }, -5);
  for (const m of [last, first]) assert.ok(dates.monthGrid(m.year, m.month, 1).every(dates.isDate));
});

test('leap years', () => {
  assert.strictEqual(dates.daysInMonth(2028, 2), 29);
  assert.strictEqual(dates.daysInMonth(2027, 2), 28);
  assert.strictEqual(dates.daysInMonth(2000, 2), 29);
  assert.strictEqual(dates.daysInMonth(2100, 2), 28);
  assert.ok(dates.isDate('2028-02-29'));
  assert.ok(!dates.isDate('2027-02-29'));
  assert.strictEqual(dates.addDays('2028-02-28', 1), '2028-02-29');
  assert.strictEqual(dates.addDays('2027-02-28', 1), '2027-03-01');
});

test('a grid holds its whole month once, in order, from the first day of the week', () => {
  for (const firstDay of [1, 6, 7]) {
    const starts = new Set();
    for (let i = 0; i < 48; i++) {
      const { year, month } = dates.addMonths({ year: 2025, month: 1 }, i);
      const grid = dates.monthGrid(year, month, firstDay);
      assert.strictEqual(grid.length, 42);
      assert.strictEqual(new Date(`${grid[0]}T00:00:00Z`).getUTCDay(), firstDay % 7);
      grid.forEach((d, n) => assert.strictEqual(d, dates.addDays(grid[0], n)));
      const inMonth = grid.filter((d) => d.startsWith(dates.dateKey(year, month, 1).slice(0, 7)));
      assert.strictEqual(inMonth.length, dates.daysInMonth(year, month));
      const at = grid.indexOf(dates.dateKey(year, month, 1));
      assert.ok(at >= 0 && at < 7);
      starts.add(at);
    }
    assert.strictEqual(starts.size, 7, 'every starting weekday came up');
  }
});

test('known months: January 2027 starts on a Friday, August 2027 on a Sunday', () => {
  assert.strictEqual(dates.monthGrid(2027, 1, 7)[0], '2026-12-27');
  assert.strictEqual(dates.monthGrid(2027, 1, 1)[0], '2026-12-28');
  assert.strictEqual(dates.monthGrid(2027, 8, 7)[0], '2027-08-01');
  assert.strictEqual(dates.monthGrid(2027, 8, 1)[0], '2027-07-26');
});

test('date keys are padded, local, and only real dates pass', () => {
  assert.strictEqual(dates.dateKey(2027, 3, 7), '2027-03-07');
  assert.deepStrictEqual(dates.parts('2027-03-07'), [2027, 3, 7]);
  assert.strictEqual(dates.today(new Date(2027, 0, 1, 0, 0, 1)), D);
  assert.strictEqual(dates.today(new Date(2027, 0, 1, 23, 59, 59)), D);
  for (const bad of ['2027-1-1', '2027-13-01', '2027-00-10', '2027-04-31', '01-01-2027', '2027-01-01T00:00', ' 2027-01-01', '', '__proto__', null, undefined, 20270101, ['2027-01-01']]) {
    assert.ok(!dates.isDate(bad), String(bad));
  }
});

// ---- notes ---------------------------------------------------------------------

test('a note is added, edited and deleted, line breaks and all', () => {
  const dir = tmp(), c = reopened(dir);
  assert.deepStrictEqual(c.setNote(D, 'one\ntwo'), { note: 'one\ntwo', tasks: [] });
  assert.strictEqual(entry(reopened(dir), D).note, 'one\ntwo');
  c.setNote(D, 'three');
  assert.strictEqual(entry(reopened(dir), D).note, 'three');
  assert.deepStrictEqual(c.setNote(D, ''), { note: '', tasks: [] });
  assert.deepStrictEqual(onDisk(dir), {}, 'an empty date leaves the file');
});

test('a note of only spaces is no note', () => {
  const c = reopened(tmp());
  assert.strictEqual(c.setNote(D, ' \n ').note, '');
  assert.strictEqual(entry(c, D), undefined);
});

// ---- tasks ---------------------------------------------------------------------

test('tasks are added in order, completed, reopened, renamed and deleted', () => {
  const dir = tmp(), c = reopened(dir);
  for (const t of ['a', '  b \n b ', 'c']) c.addTask(D, t);
  let [a, b, last] = entry(reopened(dir), D).tasks;
  assert.deepStrictEqual([a.text, b.text, last.text], ['a', 'b b', 'c']);
  assert.ok(new Set([a.id, b.id, last.id]).size === 3 && !a.completed);

  c.setTask(D, b.id, { completed: true });
  assert.deepStrictEqual(entry(reopened(dir), D).tasks.map((t) => t.completed), [false, true, false]);
  c.setTask(D, b.id, { completed: false });
  assert.deepStrictEqual(entry(reopened(dir), D).tasks.map((t) => t.completed), [false, false, false]);
  c.setTask(D, b.id, { text: 'B' });
  c.removeTask(D, a.id);
  assert.deepStrictEqual(entry(reopened(dir), D).tasks.map((t) => t.text), ['B', 'c']);
});

test('the note and the tasks of a date do not touch each other', () => {
  const dir = tmp(), c = reopened(dir);
  c.setNote(D, 'n');
  const { tasks: [t] } = c.addTask(D, 't');
  c.setNote(D, '');
  assert.deepStrictEqual(onDisk(dir)[D], { note: '', tasks: [t] });
  c.setNote(D, 'again');
  c.removeTask(D, t.id);
  assert.deepStrictEqual(onDisk(dir)[D], { note: 'again', tasks: [] });
});

test('many quick changes all land', () => {
  const dir = tmp(), c = reopened(dir);
  for (let i = 0; i < 40; i++) c.addTask(D, `task ${i}`);
  for (const t of entry(c, D).tasks) c.setTask(D, t.id, { completed: true });
  const { tasks } = entry(reopened(dir), D);
  assert.deepStrictEqual(tasks.map((t) => t.text), Array.from({ length: 40 }, (_, i) => `task ${i}`));
  assert.ok(tasks.every((t) => t.completed));
});

test('dates are kept apart, and what is returned is a copy', () => {
  const dir = tmp(), c = reopened(dir);
  c.setNote(D, 'first');
  c.addTask(E, 'second');
  c.setNote(D, 'changed');
  entry(c, E).tasks[0].text = 'not stored';
  const again = reopened(dir);
  assert.strictEqual(entry(again, D).note, 'changed');
  assert.deepStrictEqual(entry(again, E).tasks.map((t) => t.text), ['second']);
  assert.deepStrictEqual(Object.keys(c.range('2027-01-02', '2027-12-31')), [E]);
  const { tasks: [t] } = entry(c, E);
  assert.strictEqual(c.setTask(D, t.id, { completed: true }), null, 'a task of another date');
});

// ---- the file ------------------------------------------------------------------

test('nothing is written when nothing changes', () => {
  const dir = tmp(), c = reopened(dir);
  assert.ok(!fs.existsSync(path.join(dir, 'calendar.json')), 'reading creates no file');
  c.setNote(D, '');
  assert.ok(!fs.existsSync(path.join(dir, 'calendar.json')), 'nor does deleting what is not there');
  c.setNote(D, 'n');
  const { tasks: [t] } = c.addTask(D, 't');
  let writes = 0;
  c.save = () => { writes++; };
  c.setNote(D, 'n');
  c.setTask(D, t.id, { text: 't', completed: false });
  c.removeTask(D, 'unknown');
  assert.strictEqual(writes, 0);
});

test('a missing folder is created', () => {
  const dir = path.join(tmp(), 'new', 'folder');
  reopened(dir).setNote(D, 'n');
  assert.strictEqual(onDisk(dir)[D].note, 'n');
  assert.deepStrictEqual(fs.readdirSync(dir), ['calendar.json'], 'no temporary file stays');
});

test('a damaged file is set aside, not lost', () => {
  for (const bad of ['{"2027-01-01": {"note": "ha', '[]', 'null', '']) {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'calendar.json'), bad);
    const c = quietly(() => reopened(dir));
    assert.deepStrictEqual(c.range(D, E), {});
    c.setNote(D, 'new');
    assert.strictEqual(onDisk(dir)[D].note, 'new');
    const kept = fs.readdirSync(dir).find((f) => f.startsWith('calendar.damaged-'));
    assert.strictEqual(fs.readFileSync(path.join(dir, kept), 'utf8'), bad);
  }
});

test('a file that cannot be read now is never overwritten, and read later', () => {
  const dir = tmp(), file = path.join(dir, 'calendar.json');
  fs.mkdirSync(file); // reading a folder fails, but not with "not found"
  const c = new Calendar(dir);
  quietly(() => {
    assert.strictEqual(c.load(), false);
    assert.strictEqual(c.setNote(D, 'n'), null);
    assert.strictEqual(c.range(D, D), null);
  });
  fs.rmdirSync(file);
  fs.writeFileSync(file, JSON.stringify({ [E]: { note: 'old', tasks: [] } }));
  c.setNote(D, 'n');
  assert.deepStrictEqual(Object.keys(onDisk(dir)).sort(), [D, E]);
});

test('a failed write keeps the change and is tried again', () => {
  const dir = tmp(), c = reopened(dir), real = fs.renameSync;
  fs.renameSync = () => { throw new Error('locked'); };
  try { quietly(() => c.setNote(D, 'n')); } finally { fs.renameSync = real; }
  assert.strictEqual(entry(c, D).note, 'n');
  c.flush();
  assert.strictEqual(onDisk(dir)[D].note, 'n');
});

test('a hand-edited file: what is valid stays', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'calendar.json'), '\uFEFF' + JSON.stringify({
    [D]: { note: 5, tasks: [{ id: 'x', text: 'ok', completed: 'yes' }, { text: 'no id' }, { id: 'x', text: 'same id' }, { id: 'y' }, null] },
    [E]: { tasks: 'none' }, '2027-02-30': { note: 'no such day' }, junk: { note: 'x' },
  }));
  const c = reopened(dir);
  assert.deepStrictEqual(Object.keys(c.range('1000-01-01', '9999-12-31')), [D]);
  const { note, tasks } = entry(c, D);
  assert.strictEqual(note, '');
  assert.deepStrictEqual(tasks.map((t) => [t.text, t.completed]), [['ok', false], ['no id', false], ['same id', false]]);
  assert.strictEqual(new Set(tasks.map((t) => t.id)).size, 3);
});

// ---- what the page may send ------------------------------------------------------

test('input that is not a date, a text or a known task is refused', () => {
  const dir = tmp(), c = reopened(dir);
  const { tasks: [t] } = c.addTask(D, 'keep');
  for (const date of ['2027-02-30', '../settings', '__proto__', 'constructor', null, 5, {}]) {
    assert.strictEqual(c.setNote(date, 'x'), null);
    assert.strictEqual(c.addTask(date, 'x'), null);
    assert.strictEqual(c.setTask(date, t.id, { completed: true }), null);
    assert.strictEqual(c.removeTask(date, t.id), null);
    assert.strictEqual(c.range(date, D), null);
    assert.strictEqual(c.range(D, date), null);
  }
  for (const text of [null, undefined, 5, {}, ['x']]) {
    assert.strictEqual(c.setNote(D, text), null);
    assert.strictEqual(c.addTask(D, text), null);
  }
  for (const text of ['', '   ', '\n']) assert.strictEqual(c.addTask(D, text), null);
  for (const patch of [null, 'x', [], { completed: 'yes' }, { text: 5 }, { text: ' ' }]) assert.strictEqual(c.setTask(D, t.id, patch), null);
  assert.strictEqual(c.setTask(D, null, { completed: true }), null);
  c.setTask(D, t.id, { completed: true, id: 'other', extra: 1 });
  assert.deepStrictEqual(onDisk(dir), { [D]: { note: '', tasks: [{ id: t.id, text: 'keep', completed: true }] } });
});

test('lengths and the number of tasks are limited', () => {
  const c = reopened(tmp());
  c.save = () => true;
  assert.strictEqual(c.setNote(D, 'x'.repeat(MAX_NOTE + 5)).note.length, MAX_NOTE);
  assert.strictEqual(c.addTask(D, 'x'.repeat(MAX_TASK + 5)).tasks[0].text.length, MAX_TASK);
  for (let i = 1; i < MAX_TASKS; i++) assert.ok(c.addTask(D, 'x'));
  assert.strictEqual(c.addTask(D, 'one too many'), null);
});

test('the page has the same limits as the store', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'island.html'), 'utf8');
  const limit = (id) => Number((new RegExp(`id="${id}"[^>]*maxlength="(\\d+)"`).exec(html) || [])[1]);
  assert.strictEqual(limit('calNote'), MAX_NOTE);
  assert.strictEqual(limit('calNew'), MAX_TASK);
});
