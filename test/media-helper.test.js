// MediaHelper's restarts, with an smtc.exe that can't start (missing, or
// quarantined by an antivirus). Before 0.8.1 the failed spawn had no 'error'
// listener: an uncaught error in the main process.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const { MediaHelper } = require('../media/helper');

const MISSING = path.join(os.tmpdir(), 'island-no-such-dir', 'smtc.exe');

test('a missing smtc.exe is an error event, not a crash, and is retried', async () => {
  const m = new MediaHelper({ exe: MISSING, retryMs: 5, slowRetryMs: 40 });
  const errors = [], exits = [], states = [], privacy = [];
  m.on('error', (e) => errors.push(e));
  m.on('exit', (code) => exits.push(code));
  m.on('state', (s) => states.push(s));
  m.on('privacy', (p) => privacy.push(p));
  m.state = { status: 'playing', title: 'old song' }; // what it showed before failing
  m.privacy = { cam: ['Camera'], mic: [] };
  await m.start();
  await new Promise((r) => setTimeout(r, 300));
  m.stop();
  const exitsAtStop = exits.length;
  await new Promise((r) => setTimeout(r, 100));

  assert.ok(errors.some((e) => e.code === 'ENOENT'), 'spawn failure reported as an error event');
  assert.ok(exits.every((c) => c === 'ENOENT'));
  // 5 fast retries (5+10+15+20+25 ms), then once per slowRetryMs
  assert.ok(exits.length >= 7, `kept retrying after giving up (${exits.length} tries)`);
  assert.strictEqual(errors.filter((e) => /keeps exiting/.test(e.message)).length, 1, 'gives up once');
  assert.deepStrictEqual(states, [{ none: true }], 'shows nothing playing once it gives up');
  assert.deepStrictEqual(privacy, [{ cam: [], mic: [] }], 'and no camera or mic');
  assert.strictEqual(exits.length, exitsAtStop, 'no retries after stop()');
});

test('an smtc.exe that is not a program (it throws in spawn) is retried too', async () => {
  const fs = require('fs');
  const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'island-smtc-')), 'smtc.exe');
  fs.writeFileSync(bad, 'not a program');
  const m = new MediaHelper({ exe: bad, retryMs: 5, slowRetryMs: 40 });
  const exits = [];
  m.on('error', () => {});
  m.on('exit', (code) => exits.push(code));
  await m.start();
  await new Promise((r) => setTimeout(r, 150));
  m.stop();
  assert.ok(exits.length >= 3, `retried (${exits.length} tries)`);
});

test('a command to a helper that is not running is dropped', () => {
  const m = new MediaHelper({ exe: MISSING });
  assert.doesNotThrow(() => m.command('toggle'));
});
