// settings.js: defaults and validation of the stored settings.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Settings, DEFAULTS } = require('../settings');

function load(raw) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-settings-'));
  if (raw !== undefined) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(raw));
  return new Settings(dir).load();
}

test('camera and mic dot: on by default, closed notch off by default', () => {
  assert.strictEqual(DEFAULTS.privacyDot, true);
  assert.strictEqual(DEFAULTS.privacyClosed, false);
  const v = load();
  assert.strictEqual(v.privacyDot, true);
  assert.strictEqual(v.privacyClosed, false);
});

test('camera and mic settings keep booleans and ignore anything else', () => {
  assert.deepStrictEqual(
    (({ privacyDot, privacyClosed }) => ({ privacyDot, privacyClosed }))(load({ privacyDot: false, privacyClosed: true })),
    { privacyDot: false, privacyClosed: true },
  );
  const v = load({ privacyDot: 'no', privacyClosed: 1 });
  assert.strictEqual(v.privacyDot, true);
  assert.strictEqual(v.privacyClosed, false);
});

test('connection peeks: on by default, only a boolean changes it', () => {
  assert.strictEqual(load().connectionPeeks, true);
  assert.strictEqual(load({ connectionPeeks: false }).connectionPeeks, false);
  assert.strictEqual(load({ connectionPeeks: 0 }).connectionPeeks, true);
});

test('settings written before 0.7.0 get the new defaults', () => {
  const v = load({ glass: false, songColor: 10 });
  assert.strictEqual(v.glass, false);
  assert.strictEqual(v.songColor, 10);
  assert.strictEqual(v.privacyDot, true);
  assert.strictEqual(v.privacyClosed, false);
});
