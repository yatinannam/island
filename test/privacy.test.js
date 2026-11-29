// smtc.exe camera / microphone watcher. Real camera and mic use can't be made in
// a test, so ISLAND_PRIVACY_FAKE feeds it process ids from a file ("cam <pid>",
// "mic <pid>"); this covers naming, merging and when lines are sent. The real
// sources (Media Foundation sensor activity, capture audio sessions) were checked
// by hand with the Camera app and Google Meet.
// Builds media/bin/smtc.exe with Windows' csc.exe when it is out of date.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { build, MediaHelper } = require('../media/helper');

const FAKE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'island-privacy-')), 'in-use.txt');
const ME = process.pid; // a process that surely runs: this test's node.exe
const GONE = 4294967000; // no such process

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

const feed = (...lines) => fs.writeFileSync(FAKE, lines.join('\n'));

before(async () => {
  const exe = await build();
  feed();
  proc = spawn(exe, [], {
    env: { ...process.env, ISLAND_PRIVACY_FAKE: FAKE },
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
  fs.rmSync(path.dirname(FAKE), { recursive: true, force: true });
});

test('start: nothing in use', async () => {
  const m = await waitFor(() => true);
  assert.deepStrictEqual(m, { type: 'privacy', cam: [], mic: [] });
});

let myName;

test('a process using the camera shows by its exe description', async () => {
  feed(`cam ${ME}`);
  const m = await waitFor((x) => x.cam.length > 0);
  assert.strictEqual(m.cam.length, 1, JSON.stringify(m));
  assert.ok(/node/i.test(m.cam[0]), m.cam[0]);
  assert.deepStrictEqual(m.mic, []);
  myName = m.cam[0];
});

test('a process that is gone is left out', async () => {
  feed(`cam ${ME}`, `cam ${GONE}`);
  await assert.rejects(waitFor(() => true, 1200));
});

test('the same app twice is one name, and the mic is its own list', async () => {
  feed(`cam ${ME}`, `cam ${ME}`, `mic ${ME}`);
  const m = await waitFor((x) => x.mic.length > 0);
  assert.deepStrictEqual(m, { type: 'privacy', cam: [myName], mic: [myName] });
});

test('stopping the camera takes it out', async () => {
  feed(`mic ${ME}`);
  const m = await waitFor((x) => x.cam.length === 0);
  assert.deepStrictEqual(m, { type: 'privacy', cam: [], mic: [myName] });
});

test('no line when nothing changed', async () => {
  feed(`mic ${ME}`, 'garbage line', 'cam notapid');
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
