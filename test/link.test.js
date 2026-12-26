// yatin-island://settings (link.js): the only link island takes. Websites can
// send anything, so most of this is about what it must refuse.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const link = require('../link');

const EXE = 'C:\\Programs\\island\\island.exe';
const pkg = require('../package.json');

test('the settings, with and without a position', () => {
  assert.deepStrictEqual(link.parse('yatin-island://settings'), { at: null });
  assert.deepStrictEqual(link.parse('yatin-island://settings/'), { at: null });
  assert.deepStrictEqual(link.parse('YATIN-ISLAND://Settings'), { at: null });
  assert.deepStrictEqual(link.parse('yatin-island://settings?x=100&y=200'), { at: { x: 100, y: 200 } });
  assert.deepStrictEqual(link.parse('yatin-island://settings/?x=-1920&y=0'), { at: { x: -1920, y: 0 } });
  assert.deepStrictEqual(link.parse('yatin-island://settings?x=-0&y=5'), { at: { x: 0, y: 5 } });
});

test('anything else is refused', () => {
  for (const bad of [
    undefined, null, 7, {}, '', 'yatin-island:', 'yatin-island://', 'yatin-island:settings', 'yatin-island://open',
    'yatin-island://quit', 'yatin-island://settingsx', 'yatin-island://settings/quit', 'yatin-island://settings#x',
    'yatin-island://settings?', 'yatin-island://settings?x=1', 'yatin-island://settings?y=1&x=1',
    'yatin-island://settings?x=1&y=2&z=3', 'yatin-island://settings?x=1&y=2 --quit', 'yatin-island://settings?x=1.5&y=2',
    'yatin-island://settings?x=123456&y=2', 'yatin-island://settings?x=+1&y=2', 'yatin-island://settings?x=1e3&y=2',
    'yatin-island://settings?x=&y=', 'yatin-island://settings?x=NaN&y=2', 'yatin-island://settings\n?x=1&y=2',
    'yatin-island://settings?x=1&y=2\n', ' yatin-island://settings', 'prahaar-droplet://settings',
    `yatin-island://settings?x=1&y=${'0'.repeat(80)}`,
  ]) assert.strictEqual(link.parse(bad), null, String(bad));
});

test('command lines: no link, a good one, a bad one', () => {
  assert.strictEqual(link.fromArgs([EXE]), null);
  assert.strictEqual(link.fromArgs([EXE, '--quit']), null);
  assert.deepStrictEqual(link.fromArgs([EXE, '--', 'yatin-island://settings?x=1&y=2']), { ok: true, at: { x: 1, y: 2 } });
  assert.deepStrictEqual(link.fromArgs([EXE, 'yatin-island://settings']), { ok: true, at: null }); // the Store package
  // Electron adds switches of its own before it
  assert.deepStrictEqual(link.fromArgs([EXE, '--allow-file-access-from-files', '--', 'Yatin-Island://settings']), { ok: true, at: null });
  assert.deepStrictEqual(link.fromArgs([EXE, '--', 'yatin-island://quit']), { ok: false });
});

test('a link that broke out of its quotes is still a link, so main ignores the switches with it', () => {
  assert.deepStrictEqual(link.fromArgs([EXE, '--', 'yatin-island://x', '--start-with-windows', 'on']), { ok: false });
  assert.deepStrictEqual(link.fromArgs([EXE, '--quit', 'yatin-island://settings']), { ok: true, at: null });
  // and main asks for the link before it reads any switch
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(!/process\.argv\.(includes|indexOf)/.test(main), 'switches are read from ARGS');
});

// The same cases give the same bounds in droplet (its test/link.test.js): the two must agree.
test('the top edge stays where it was asked; too tall for the room below, the window gets shorter', () => {
  const work = { x: 0, y: 0, width: 1920, height: 1040 };
  const at = (x, y, h = 640, area = work) => {
    const b = link.place(area, { x, y }, 360, h, 12);
    return [b.x, b.y, b.width, b.height];
  };
  assert.deepStrictEqual(at(100, 200), [100, 200, 360, 640]);
  assert.deepStrictEqual(at(100, 388), [100, 388, 360, 640], 'just fits');
  assert.deepStrictEqual(at(100, 389), [100, 389, 360, 639], 'one short');
  assert.deepStrictEqual(at(100, 500), [100, 500, 360, 528], 'shorter, not higher');
  assert.deepStrictEqual(at(99999, 99999), [1560, 788, 360, 240], 'off the screen: the least it can be');
  assert.deepStrictEqual(at(100, 1000, 200), [100, 828, 360, 200], 'a short window whole');
  assert.deepStrictEqual(at(-99999, -5), [0, 0, 360, 640]);
  assert.deepStrictEqual(at(-1000, 50, 640, { x: -1920, y: 40, width: 1920, height: 1000 }), [-1000, 50, 360, 640], 'a screen on the left');
});

test('a page that grows while open keeps its top edge and never passes the bottom', () => {
  const work = { x: 0, y: 0, width: 1536, height: 816 };
  let last = 0;
  for (const h of [200, 300, 500, 560, 700, 878, 1200]) {
    const b = link.place(work, { x: 900, y: 250 }, 360, h, 12);
    assert.strictEqual(b.y, 250, `${h}`);
    assert.ok(b.height >= last && b.y + b.height <= 804, `${h}`);
    last = b.height;
  }
  assert.strictEqual(last, 554);
});

test('both packages register the link, and the file ships', () => {
  assert.ok(pkg.build.files.includes('link.js'));
  assert.strictEqual(pkg.build.nsis.include, 'scripts/installer.nsh');
  const nsh = fs.readFileSync(path.join(__dirname, '..', pkg.build.nsis.include), 'utf8');
  assert.match(nsh, /yatin-island\\shell\\open\\command" "" '"\$INSTDIR\\island\.exe" -- "%1"'/);
  const xml = fs.readFileSync(path.join(__dirname, '..', pkg.build.appx.customExtensionsPath), 'utf8');
  assert.match(xml, /<uap:Protocol Name="yatin-island">/);
});
