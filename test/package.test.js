// A file main.js needs but package.json doesn't list is missing only in the
// installed app: check the list here.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const files = new Set(require('../package.json').build.files);

test('every local file the main process requires ships with the app', () => {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const [, r] of src.matchAll(/require\('(\.[^']+)'\)/g)) visit(path.posix.join(path.posix.dirname(file), r) + '.js');
  };
  visit('main.js');
  assert.deepStrictEqual([...seen].filter((f) => !files.has(f)), []);
});
