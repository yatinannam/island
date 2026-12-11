// shelf.js: drops that have no file on disk are stored in shelf-files. In the
// Store package Windows redirects that folder, so other apps can't see the path
// island wrote to: a junction stands in for the redirect here.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Shelf } = require('../shelf');

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'island-shelf-')));
const gone = async (p) => {
  for (let i = 0; i < 50 && fs.existsSync(p); i++) await new Promise((r) => setTimeout(r, 20));
  return !fs.existsSync(p);
};
function redirected() {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'real'));
  fs.symlinkSync(path.join(root, 'real'), path.join(root, 'seen'), 'junction');
  return { real: path.join(root, 'real'), seen: path.join(root, 'seen') };
}

test('a stored drop is kept under its real path, so other apps can open it', () => {
  const { real, seen } = redirected();
  const shelf = new Shelf(seen);
  assert.ok(shelf.addData('cat.png', Buffer.from('x')));
  const [item] = shelf.items;
  assert.strictEqual(item.path, path.join(real, 'shelf-files', item.id, 'cat.png'));
});

test('removing a stored drop deletes its folder, redirected or not', async () => {
  for (const dir of [redirected().seen, tmp()]) {
    const shelf = new Shelf(dir);
    shelf.addData('cat.png', Buffer.from('x'));
    const folder = path.dirname(shelf.items[0].path);
    shelf.clear();
    assert.ok(await gone(folder));
  }
});

test('nothing outside shelf-files is ever deleted', async () => {
  const dir = tmp();
  const shelf = new Shelf(dir);
  const mine = path.join(dir, 'mine');
  fs.mkdirSync(mine);
  fs.writeFileSync(path.join(mine, 'keep.txt'), 'x');
  const file = path.join(mine, 'keep.txt');
  for (const id of ['mine', '..', '.', '', '938b3193-21cc-4518-b1dd-db69108b43c6']) {
    shelf.dispose({ id, path: file, temp: true });
    shelf.dispose({ id, path: file, temp: false });
  }
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(fs.existsSync(file));
});
