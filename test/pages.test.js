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
test('pages', { concurrency: 4, skip }, async (t) => {
  await Promise.all([
    t.test('an answer after a connection peek has no connection dot', async (t) => {
      const got = await scene(t, 'answerAfterConnection');
      for (const g of got) assert.deepStrictEqual([g.connection.dot, g.connection.off, g.connection.icon], [true, true, 'ic-link']);
      assert.deepStrictEqual(got.map((g) => [g.result.status, g.result.icon, g.result.dot, g.result.off]), [
        ['Allowed', 'ic-ok', false, false], ['Denied', 'ic-err', false, false], ['Already answered', 'ic-dim', false, false],
      ]);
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
  ]);
});
