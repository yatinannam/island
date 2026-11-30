// "Connect Claude Code": adds island's hooks to ~/.claude/settings.json, and
// removes exactly those again. Everything else in the file (other hooks,
// plugins, settings) is kept. The file is backed up before every change.
//
// Each hook runs islandctl.exe directly (exec form, no shell) in the
// background (async), so Claude Code never waits for it. The exception is
// PermissionRequest: it runs `islandctl ask`, which Claude Code waits for, so
// the question can be answered from the island (it prints nothing when it
// isn't, and Claude Code asks in the terminal as before).
//
// Connecting also wraps the status line: Claude Code hands the plan's usage
// limits only to its status line command, so `islandctl status --tee` reads
// them, sends them to the island and passes the same input on to the user's
// own status line command, if there was one. Disconnecting restores it.

const fs = require('fs');
const os = require('os');
const path = require('path');

// Claude Code's own setting for where its config lives (default ~/.claude).
const DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const FILE = path.join(DIR, 'settings.json');
const BACKUP = path.join(DIR, 'settings.island-backup.json');

const EVENTS = [
  'UserPromptSubmit',     // working
  'Stop', 'StopFailure',  // finished / ended on an error
  'Notification',         // needs you: permission prompt, question
  'PermissionRequest',    // which tool a permission prompt is for; answered from the island (`ask`)
  'PostToolUse', 'PostToolUseFailure', 'PermissionDenied', // Claude moved on: clears needs-you
  'SubagentStart', 'SubagentStop', // subagents, each listed under its session
  'SessionEnd',           // session closed
];
// Added after 0.4: a connection made then lacks only these, and island adds
// them by itself (upgrade) instead of showing "Not fully connected".
const NEW_EVENTS = ['SubagentStart'];

// The hook entry island writes for an event.
function entry(exe, event) {
  if (event === 'PermissionRequest') return { type: 'command', command: exe, args: ['ask'], timeout: 600 };
  return { type: 'command', command: exe, args: ['hook'], async: true, timeout: 10 };
}

const isOurs = (h) => !!h && h.type === 'command' && typeof h.command === 'string'
  && /islandctl\.exe$/i.test(h.command) && Array.isArray(h.args) && (h.args[0] === 'hook' || h.args[0] === 'ask');

// --- status line wrapper ---------------------------------------------------
// Claude Code runs statusLine.command in bash (Git Bash on Windows), so the
// path uses forward slashes and sits in double quotes; `$` and backticks are
// escaped there. The previous command runs in a subshell on its own lines, so
// a trailing comment or a missing `;` in it can't swallow the `)`.

const quote = (exe) => '"' + String(exe).replace(/\\/g, '/').replace(/[$`]/g, '\\$&') + '"';
// `"<path ending islandctl.exe>" status` at the start of the command.
const WRAP_HEAD = /^"((?:[^"\\]|\\.)*islandctl\.exe)" status(?= |$)/i;
const WRAP_TAIL = /^ --tee \| \(\n([\s\S]*)\n\)$/;

const hasCommand = (sl) => !!sl && typeof sl.command === 'string' && sl.command.trim() !== '';
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// The statusLine object that runs islandctl and then `prev` (an earlier
// statusLine object, or null). Every other property of `prev` is kept.
function wrapStatusLine(exe, prev) {
  const head = `${quote(exe)} status`;
  const command = hasCommand(prev) ? `${head} --tee | (\n${prev.command}\n)` : head;
  return { ...(prev || {}), type: 'command', command };
}

// { ours, prev, exe }. ours: the statusLine is island's wrapper; prev is then
// the statusLine it wrapped (its command restored, every other property as it
// is) or null when it wrapped none, and exe the islandctl path it runs. When
// the statusLine isn't ours, prev is the statusLine itself (or null).
function unwrapStatusLine(sl) {
  const m = isObject(sl) && typeof sl.command === 'string' ? WRAP_HEAD.exec(sl.command) : null;
  if (!m) return { ours: false, prev: isObject(sl) ? sl : null, exe: null };
  const exe = m[1].replace(/\\(.)/g, '$1');
  const tail = WRAP_TAIL.exec(sl.command.slice(m[0].length));
  return { ours: true, prev: tail ? { ...sl, command: tail[1] } : null, exe };
}

function read() {
  let text;
  try { text = fs.readFileSync(FILE, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  const data = JSON.parse(text.replace(/^﻿/, ''));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('settings.json is not a JSON object');
  return data;
}

function write(data) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  if (fs.existsSync(FILE)) fs.copyFileSync(FILE, BACKUP);
  const tmp = `${FILE}.island-tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, FILE);
}

// Our hook entries removed; empty groups and events dropped. Returns whether anything changed.
function strip(data) {
  const hooks = data.hooks;
  if (!hooks || typeof hooks !== 'object') return false;
  let changed = false;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = [];
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks)) { kept.push(g); continue; }
      const rest = g.hooks.filter((h) => !isOurs(h));
      if (rest.length !== g.hooks.length) changed = true;
      if (rest.length) kept.push({ ...g, hooks: rest });
    }
    if (kept.length) hooks[event] = kept;
    else { delete hooks[event]; changed = true; }
  }
  if (!Object.keys(hooks).length) delete data.hooks;
  return changed;
}

// Our hooks in the settings: event -> hook entry.
function ours(data) {
  const found = new Map();
  for (const [event, groups] of Object.entries(data.hooks || {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of (g && Array.isArray(g.hooks) ? g.hooks : [])) if (isOurs(h)) found.set(event, h);
    }
  }
  return found;
}

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// Everything the current island writes is there: every event, PermissionRequest
// as `ask`, and the status line wrapper.
const complete = (found, sl) => EVENTS.every((e) => found.has(e))
  && found.get('PermissionRequest').args[0] === 'ask' && sl.ours;

// 'on' (all hooks and the status line wrapper, pointing at exe), 'other'
// (all ours, but another islandctl.exe, e.g. a dev copy), 'partial', or
// 'off'. Without exe (not located yet), everything present is 'on'.
function status(exe) {
  let data;
  try { data = read(); } catch { return 'off'; }
  const found = ours(data);
  const sl = unwrapStatusLine(data.statusLine);
  if (!found.size && !sl.ours) return 'off';
  if (!complete(found, sl)) return 'partial';
  if (!exe) return 'on';
  return [...found.values()].every((h) => samePath(h.command, exe)) && samePath(sl.exe, exe) ? 'on' : 'other';
}

// A connection from an older island (every hook ours, pointing at this
// islandctl, missing only what was added since: SubagentStart,
// PermissionRequest as `ask`, the status line wrapper): add it. Returns
// whether it wrote. Anything else (another copy's hooks, a hook removed by
// hand) is left for the user to switch off and on.
function upgrade(exe) {
  let data;
  try { data = read(); } catch { return false; }
  const found = ours(data);
  if (!found.size || ![...found.values()].every((h) => samePath(h.command, exe))) return false;
  const missing = EVENTS.filter((e) => !found.has(e));
  if (!missing.every((e) => NEW_EVENTS.includes(e))) return false;
  const sl = unwrapStatusLine(data.statusLine);
  const wrapped = sl.ours && samePath(sl.exe, exe);
  if (!missing.length && found.get('PermissionRequest').args[0] === 'ask' && wrapped) return false;
  connect(exe);
  return true;
}

// No config folder, no Claude Code.
function installed() {
  return fs.existsSync(DIR);
}

function connect(exe) {
  const data = read();
  strip(data);
  if (!data.hooks || typeof data.hooks !== 'object') data.hooks = {};
  for (const event of EVENTS) {
    const groups = Array.isArray(data.hooks[event]) ? data.hooks[event] : [];
    groups.push({ hooks: [entry(exe, event)] });
    data.hooks[event] = groups;
  }
  // Our own wrapper is unwrapped first, so it is never wrapped twice.
  data.statusLine = wrapStatusLine(exe, unwrapStatusLine(data.statusLine).prev);
  write(data);
}

function disconnect() {
  const data = read();
  let changed = strip(data);
  // Only our wrapper: a status line the user set since is theirs.
  const sl = unwrapStatusLine(data.statusLine);
  if (sl.ours) {
    if (sl.prev) data.statusLine = sl.prev;
    else delete data.statusLine;
    changed = true;
  }
  if (changed) write(data);
}

module.exports = {
  status, installed, connect, disconnect, upgrade, wrapStatusLine, unwrapStatusLine, FILE, BACKUP, EVENTS,
};
