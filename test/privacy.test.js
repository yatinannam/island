// smtc.exe camera / microphone watcher, against a scratch registry root
// (ISLAND_PRIVACY_ROOT), never the real CapabilityAccessManager ConsentStore.
// Builds media/bin/smtc.exe with Windows' csc.exe when it is out of date.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const readline = require('readline');
const { build, MediaHelper } = require('../media/helper');

const ROOT = `Software\\island-test-privacy-${crypto.randomBytes(6).toString('hex')}`;
const HK = `HKCU\\${ROOT}`;
// An exe that surely runs (this test's own node.exe): unpackaged entries count only while their exe runs.
const NODE = `${HK}\\webcam\\NonPackaged\\${process.execPath.replace(/\\/g, '#')}`;
const GONE = `${HK}\\webcam\\NonPackaged\\C:#nowhere#island-test-not-running.exe`;
const TEAMS = `${HK}\\microphone\\MSTeams_8wekyb3d8bbwe`;

function reg(...args) {
  execFileSync('reg.exe', args, { windowsHide: true, stdio: 'ignore' });
}

function qword(key, name, value) {
  reg('add', key, '/v', name, '/t', 'REG_QWORD', '/d', String(value), '/f');
}

let proc = null;
const queue = []; // privacy lines not yet taken
let waiter = null;

// Next privacy line that matches, skipping others; state/art/error lines are ignored.
function waitFor(match, ms = 5000) {
  return new Promise((resolve, reject) => {
    const take = () => {
      while (queue.length) {
        const m = queue.shift();
        if (match(m)) { waiter = null; clearTimeout(timer); resolve(m); return true; }
      }
      return false;
    };
    const timer = setTimeout(() => { waiter = null; reject(new Error(`no matching privacy line in ${ms} ms`)); }, ms);
    if (!take()) waiter = take;
  });
}

before(async () => {
  const exe = await build();
  reg('add', `${HK}\\webcam`, '/f');
  reg('add', `${HK}\\microphone`, '/f');
  proc = spawn(exe, [], {
    env: { ...process.env, ISLAND_PRIVACY_ROOT: ROOT },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  readline.createInterface({ input: proc.stdout }).on('line', (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.type !== 'privacy') return;
    queue.push(m);
    if (waiter) waiter();
  });
});

after(async () => {
  if (proc) {
    const exited = new Promise((resolve) => proc.once('exit', resolve));
    proc.stdin.end();
    const timer = setTimeout(() => proc.kill(), 3000);
    await exited;
    clearTimeout(timer);
  }
  try { reg('delete', HK, '/f'); } catch { /* never created */ }
});

test('start: nothing in use', async () => {
  const m = await waitFor(() => true);
  assert.deepStrictEqual(m, { type: 'privacy', cam: [], mic: [] });
});

let nodeName;

test('an unpackaged exe using the camera shows by its description', async () => {
  qword(NODE, 'LastUsedTimeStop', 0);
  qword(NODE, 'LastUsedTimeStart', 1);
  const m = await waitFor((x) => x.cam.length > 0);
  assert.strictEqual(m.cam.length, 1, JSON.stringify(m));
  assert.ok(/node/i.test(m.cam[0]), m.cam[0]);
  assert.deepStrictEqual(m.mic, []);
  nodeName = m.cam[0];
});

test('an unpackaged exe that is not running does not show (crashed while in use)', async () => {
  qword(GONE, 'LastUsedTimeStop', 0);
  qword(GONE, 'LastUsedTimeStart', 1);
  await assert.rejects(waitFor(() => true, 1500));
});

test('a packaged app using the microphone shows with split words', async () => {
  qword(TEAMS, 'LastUsedTimeStop', 0);
  qword(TEAMS, 'LastUsedTimeStart', 1);
  const m = await waitFor((x) => x.mic.length > 0);
  assert.deepStrictEqual(m, { type: 'privacy', cam: [nodeName], mic: ['MS Teams'] });
});

test('a stop time takes the camera entry out', async () => {
  qword(NODE, 'LastUsedTimeStop', 5);
  const m = await waitFor((x) => x.cam.length === 0);
  assert.deepStrictEqual(m, { type: 'privacy', cam: [], mic: ['MS Teams'] });
});

test('no line when nothing changed', async () => {
  qword(NODE, 'LastUsedTimeStop', 6);
  await assert.rejects(waitFor(() => true, 1000));
});

test('MediaHelper keeps and emits a validated privacy list', () => {
  const h = new MediaHelper({ exe: 'unused' });
  assert.deepStrictEqual(h.privacy, { cam: [], mic: [] });
  let got = null;
  h.on('privacy', (p) => { got = p; });
  const many = Array.from({ length: 30 }, (_, i) => `App ${i}`);
  h.onLine(JSON.stringify({ type: 'privacy', cam: ['x'.repeat(150), 7, null, 'Zoom'], mic: many }));
  assert.strictEqual(got, h.privacy);
  assert.deepStrictEqual(h.privacy.cam, ['x'.repeat(100), 'Zoom']);
  assert.strictEqual(h.privacy.mic.length, 20);
  assert.strictEqual(h.privacy.mic[19], 'App 19');
  h.onLine(JSON.stringify({ type: 'privacy', cam: 'Zoom' }));
  assert.deepStrictEqual(h.privacy, { cam: [], mic: [] });
});
