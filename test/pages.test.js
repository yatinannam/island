// What the pages draw, on the real island.html and settings.html in an offscreen
// Electron window (test/pages/harness.js).
const { test } = require('node:test');
const assert = require('node:assert');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXE = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe');
const skip = fs.existsSync(EXE) ? false : 'Electron is not downloaded yet (bun run start does that)';

function scene(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-page-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const out = path.join(dir, 'out.json');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve, reject) => {
    execFile(EXE, [path.join(__dirname, 'pages', 'harness.js'), name, out, dir], { env, windowsHide: true }, (e, _out, err) => {
      if (e) reject(new Error(`${name}: ${e.message}\n${err}`));
      else resolve(JSON.parse(fs.readFileSync(out, 'utf8')));
    });
  });
}

// Each scene is its own process and mostly waits.
test('pages', { concurrency: true, skip }, async (t) => {
  await Promise.all([
    t.test('an answer after a connection peek has no connection dot', async (t) => {
      const got = await Promise.all(['allowed', 'denied', 'tooLate'].map((name) => scene(t, name)));
      for (const g of got) assert.deepStrictEqual([g.connection.dot, g.connection.off, g.connection.icon], [true, true, 'ic-link']);
      assert.deepStrictEqual(got.map((g) => [g.result.status, g.result.icon, g.result.dot, g.result.off]), [
        ['Allowed', 'ic-ok', false, false], ['Denied', 'ic-err', false, false], ['Already answered', 'ic-dim', false, false],
      ]);
    }),
    t.test('a new peek\'s dot starts in its own color; only news in place fades over', async (t) => {
      const { first, next, inPlace } = await scene(t, 'dotColors');
      assert.deepStrictEqual([first.length, next.length], [1, 1], JSON.stringify({ first, next }));
      assert.ok(inPlace.length > 2 && inPlace.at(-1) === first[0], JSON.stringify(inPlace));
    }),
    t.test('an answer gives way to an older prompt that still waits', async (t) => {
      const { result, after } = await scene(t, 'olderPromptStays');
      assert.deepStrictEqual([result.status, after.status], ['Allowed', 'needs you · Bash']);
    }),
    t.test('a long device name never cuts Connected or Disconnected', async (t) => {
      const { peeks, banners, tool } = await scene(t, 'longNames');
      for (const p of peeks) {
        assert.deepStrictEqual([p.statusCut, p.overflow], [false, false], `${p.label}: ${p.status}`);
        assert.ok(p.labelWidth > 40, `${p.label}: ${p.labelWidth}`);
      }
      for (const b of banners) assert.deepStrictEqual([b.statusCut, b.width <= 280], [false, true], b.status);
      assert.ok(tool.labelWidth > 100, `a tool's name does not push the project out: ${tool.labelWidth}`);
    }),
    t.test('settings: the Control Center tab only with droplet installed, and nothing else moves without it', async (t) => {
      const s = await scene(t, 'settings');
      for (const k of ['without', 'withoutClaude', 'removed']) {
        assert.deepStrictEqual([s[k].tabs, s[k].island, s[k].droplet, s[k].peeks], [false, true, false, false], k);
      }
      assert.strictEqual(s.removed.height, s.without.height);
      // Yatin's 1080p screen at 125 % has room for 792 (816 less a 12 px gap on both sides).
      assert.ok(s.without.height <= 792 && !s.without.scrolls, `${s.without.height}`);
      assert.deepStrictEqual([s.installed.tabs, s.installed.island, s.installed.peeks], [true, true, true]);
      for (const k of ['off', 'starting']) assert.deepStrictEqual([s[k].tabs, s[k].island, s[k].droplet, s[k].on], [true, false, true, true], k);
      assert.ok(!Object.values(s).some((x) => x.install), 'nothing to install from here');
    }),
  ]);
});
