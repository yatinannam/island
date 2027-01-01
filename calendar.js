// Calendar store: one note and a task list per date, in <userData>/calendar.json.
//   { "2027-01-01": { "note": "...", "tasks": [{ "id", "text", "completed" }] } }
// The page calls these through IPC, so every argument is checked here. A change is
// written at once (the page already waits for a pause in the typing), through a
// temporary file, so a crash never leaves half a calendar.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { isDate } = require('./calendar-dates');

const MAX_NOTE = 10000;  // must match the page's limits (island.html)
const MAX_TASK = 300;
const MAX_TASKS = 100;   // per date
const RETRY_MS = 2000;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const noteText = (v) => (v.trim() ? v.slice(0, MAX_NOTE) : '');
const taskText = (v) => v.replace(/\s+/g, ' ').trim().slice(0, MAX_TASK);
const copy = (e) => ({ note: e.note, tasks: e.tasks.map((t) => ({ ...t })) });

// An entry from the file: what is valid in it, or null when nothing is.
function cleanEntry(raw) {
  if (!isObject(raw)) return null;
  const ids = new Set();
  const tasks = (Array.isArray(raw.tasks) ? raw.tasks : [])
    .filter((t) => isObject(t) && typeof t.text === 'string' && taskText(t.text))
    .slice(0, MAX_TASKS)
    .map((t) => {
      const id = typeof t.id === 'string' && t.id && !ids.has(t.id) ? t.id : crypto.randomUUID();
      ids.add(id);
      return { id, text: taskText(t.text), completed: t.completed === true };
    });
  const note = typeof raw.note === 'string' ? noteText(raw.note) : '';
  return note || tasks.length ? { note, tasks } : null;
}

class Calendar {
  constructor(dir) {
    this.file = path.join(dir, 'calendar.json');
    this.days = {};
    this.loaded = false;
    this.retryTimer = null;
  }

  // A damaged file is set aside under another name, never overwritten. One that
  // can't be read right now (locked by a backup, say) is tried again on the next
  // use, and nothing is written before that.
  load() {
    let text;
    this.days = {};
    this.loaded = false;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') this.loaded = true;
      else console.warn('[island] could not read the calendar:', e.message);
      return this.loaded;
    }
    try {
      const raw = JSON.parse(text.replace(/^\uFEFF/, ''));
      if (!isObject(raw)) throw new Error('not a JSON object');
      for (const [date, value] of Object.entries(raw)) {
        const entry = isDate(date) ? cleanEntry(value) : null;
        if (entry) this.days[date] = entry;
      }
      this.loaded = true;
    } catch (e) {
      console.warn('[island] calendar.json is damaged, set aside:', e.message);
      try {
        fs.renameSync(this.file, path.join(path.dirname(this.file), `calendar.damaged-${Date.now()}.json`));
        this.loaded = true;
      } catch (err) {
        console.warn('[island] could not set it aside:', err.message);
      }
    }
    return this.loaded;
  }

  // ---- reading -----------------------------------------------------------------

  // The dates from `from` to `to` that have something: { date: entry }. Null when refused.
  range(from, to) {
    if (!isDate(from) || !isDate(to) || !this.ready()) return null;
    const out = {};
    for (const [date, entry] of Object.entries(this.days)) {
      if (date >= from && date <= to) out[date] = copy(entry);
    }
    return out;
  }

  // ---- changes: each returns the date's entry as it is now, or null when refused ----

  setNote(date, text) {
    if (typeof text !== 'string') return null;
    return this.change(date, (entry) => { entry.note = noteText(text); });
  }

  addTask(date, text) {
    const clean = typeof text === 'string' ? taskText(text) : '';
    if (!clean) return null;
    return this.change(date, (entry) => {
      if (entry.tasks.length >= MAX_TASKS) return false;
      entry.tasks.push({ id: crypto.randomUUID(), text: clean, completed: false });
      return true;
    });
  }

  // patch: { text } and / or { completed }
  setTask(date, id, patch) {
    if (!isObject(patch)) return null;
    const { text, completed } = patch;
    if (text !== undefined && (typeof text !== 'string' || !taskText(text))) return null;
    if (completed !== undefined && typeof completed !== 'boolean') return null;
    return this.change(date, (entry) => {
      const task = entry.tasks.find((t) => t.id === id);
      if (!task) return false;
      if (text !== undefined) task.text = taskText(text);
      if (completed !== undefined) task.completed = completed;
      return true;
    });
  }

  removeTask(date, id) {
    return this.change(date, (entry) => {
      const i = entry.tasks.findIndex((t) => t.id === id);
      if (i < 0) return false;
      entry.tasks.splice(i, 1);
      return true;
    });
  }

  // ---- inside ------------------------------------------------------------------

  ready() { return this.loaded || this.load(); }

  // Runs `fn` on a copy of the date's entry; keeps and writes it only when it differs.
  change(date, fn) {
    if (!isDate(date) || !this.ready()) return null;
    const before = this.days[date] || { note: '', tasks: [] };
    const entry = copy(before);
    if (fn(entry) === false) return null;
    if (JSON.stringify(entry) !== JSON.stringify(before)) {
      if (entry.note || entry.tasks.length) this.days[date] = entry;
      else delete this.days[date];
      this.save();
    }
    return copy(entry);
  }

  // A failed write (disk full, file locked) is tried again until it works; what was
  // entered stays in memory meanwhile.
  save() {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const tmp = `${this.file}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.days, null, 2));
      fs.renameSync(tmp, this.file);
      return true;
    } catch (e) {
      console.warn('[island] could not save the calendar:', e.message);
      this.retryTimer = setTimeout(() => this.save(), RETRY_MS);
      return false;
    }
  }

  // At quit: one last try for a write that failed.
  flush() {
    if (this.retryTimer) this.save();
    clearTimeout(this.retryTimer);
  }
}

module.exports = { Calendar, MAX_NOTE, MAX_TASK, MAX_TASKS };
