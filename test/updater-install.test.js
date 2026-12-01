// Updater.install: island quits only once the installer really runs (the
// installer is what starts island again). Before 0.8.1 a blocked installer
// was an uncaught error, and island quit anyway and never came back.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Updater } = require('../updater');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-install-'));

function readyUpdater(file) {
  const u = new Updater({ version: '0.8.0', dir, fetch: null });
  u.file = file;
  u.state = { ...u.state, status: 'ready', version: '0.8.1' };
  return u;
}

test('an installer that cannot start resolves false and reports an error', async () => {
  const bad = path.join(dir, 'island-setup-0.8.1.exe');
  fs.writeFileSync(bad, 'not a program');
  const u = readyUpdater(bad);
  assert.strictEqual(await u.install({ relaunch: true }), false);
  assert.strictEqual(u.state.status, 'error');
  assert.match(u.state.error, /installer did not start/);
  assert.strictEqual(await u.install({ relaunch: true }), false, 'not ready any more');
});

test('an installer that starts resolves true', async () => {
  // whoami stands in for the installer: it starts, ignores the arguments, exits
  const exe = path.join(dir, 'island-setup-0.8.2.exe');
  fs.copyFileSync(path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'whoami.exe'), exe);
  const u = readyUpdater(exe);
  assert.strictEqual(await u.install({ relaunch: true }), true);
});

test('no installer file: false without starting anything', async () => {
  const u = readyUpdater(path.join(dir, 'gone.exe'));
  assert.strictEqual(await u.install({ relaunch: false }), false);
  assert.strictEqual(u.state.status, 'ready');
});
