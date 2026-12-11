// What differs in the Microsoft Store build (edition.js), and its hooks next
// to those of the GitHub build, in a scratch Claude Code config folder.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-edition-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const hooks = require('../activity/claude-hooks');
const edition = require('../edition');

const GITHUB = 'C:\\island\\resources\\islandctl.exe';
const ALIAS = 'C:\\L\\Microsoft\\WindowsApps\\islandctl.exe';

test('outside a Store package this is not the Store build', () => {
  assert.strictEqual(edition.isStore(), false);
});

test('the GitHub build keeps its tray icon id, so "always show" survives', () => {
  assert.strictEqual(edition.trayGuid('C:\\island\\island.exe'), '73166ad3-f413-5d1f-8c91-7071f56ab27f');
  assert.strictEqual(edition.trayGuid('C:\\ISLAND\\island.exe'), edition.trayGuid('C:\\island\\island.exe'));
});

test('the Store build has one tray icon id, whatever path an update gives it', () => {
  const id = edition.trayGuid('C:\\WindowsApps\\island_1\\island.exe', true);
  assert.strictEqual(edition.trayGuid('C:\\WindowsApps\\island_2\\island.exe', true), id);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notStrictEqual(id, edition.trayGuid('C:\\WindowsApps\\island_1\\island.exe'));
});

test('hooks run islandctl.exe directly, or through its alias in the Store build', () => {
  assert.strictEqual(edition.hookExe(GITHUB, false, 'C:\\L'), GITHUB);
  assert.strictEqual(edition.hookExe(GITHUB, true, 'C:\\L'), ALIAS);
  // not located yet: the Store build still knows its alias, the other one doesn't
  assert.strictEqual(edition.hookExe(null, false, 'C:\\L'), null);
  assert.strictEqual(edition.hookExe(null, true, 'C:\\L'), ALIAS);
});

test('hooks of the GitHub build read as another copy, and connecting replaces them', () => {
  fs.writeFileSync(hooks.FILE, '{}\n');
  hooks.connect(GITHUB);
  assert.strictEqual(hooks.status(ALIAS), 'other');
  hooks.connect(ALIAS);
  assert.strictEqual(hooks.status(ALIAS), 'on');
  const all = Object.values(JSON.parse(fs.readFileSync(hooks.FILE, 'utf8')).hooks).flat().flatMap((g) => g.hooks);
  assert.strictEqual(all.length, hooks.EVENTS.length);
  assert.ok(all.every((h) => h.command === ALIAS));
});

test('the alias is ready only when Windows has it', () => {
  const file = path.join(dir, 'islandctl.exe');
  assert.strictEqual(edition.aliasReady(file), false); // turned off in Windows' settings
  fs.writeFileSync(file, '');                          // a real alias is an empty reparse point too
  assert.strictEqual(edition.aliasReady(file), true);
});
