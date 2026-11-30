// island's hooks in Claude Code's settings, in a scratch config folder
// (CLAUDE_CONFIG_DIR is read when claude-hooks.js loads).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-hooks-'));
process.env.CLAUDE_CONFIG_DIR = dir;
const hooks = require('../activity/claude-hooks');

const EXE = 'C:\\x\\islandctl.exe';
const HEAD = '"C:/x/islandctl.exe" status';
const foreign = { type: 'command', command: 'C:\\tools\\notify.exe' };

// Yatin's kind of status line: a long bash one-liner full of quotes.
const REAL = `input=$(cat); g() { grep -o '"'"$1"'" *: *{[^}]*}' | head -n1 | grep -o '"used_percentage" *: *[0-9.]*' | sed 's/.*: *//'; }; m=$(printf '%s' "$input" | grep -o '"display_name" *: *"[^"]*"' | head -n1 | cut -d'"' -f4); out="\${m:-Claude}"; printf '%s' "$out"`;
const realLine = () => ({ type: 'command', command: REAL, padding: 0 });

// A 0.4-style connection: every event island had then, all pointing at `exe`.
function oldConnection(exe, skip = []) {
  const h = { Stop: [{ hooks: [foreign] }] };
  for (const event of hooks.EVENTS) {
    if (event === 'SubagentStart' || skip.includes(event)) continue;
    h[event] = [...(h[event] || []), { hooks: [{ type: 'command', command: exe, args: ['hook'], async: true, timeout: 10 }] }];
  }
  return { theme: 'dark', hooks: h };
}
// A 0.7-style connection: every event, PermissionRequest as `hook` too, no status line wrapper.
function connection07(exe) {
  const h = { Stop: [{ hooks: [foreign] }] };
  for (const event of hooks.EVENTS) {
    h[event] = [...(h[event] || []), { hooks: [{ type: 'command', command: exe, args: ['hook'], async: true, timeout: 10 }] }];
  }
  return { theme: 'dark', statusLine: realLine(), hooks: h };
}
const write = (data) => fs.writeFileSync(hooks.FILE, JSON.stringify(data, null, 2) + '\n');
const text = () => fs.readFileSync(hooks.FILE, 'utf8');
const read = () => JSON.parse(text());
const ourEntries = (data, event) => (data.hooks[event] || []).flatMap((g) => g.hooks)
  .filter((h) => /islandctl\.exe$/i.test(h.command));

beforeEach(() => { try { fs.unlinkSync(hooks.FILE); } catch {} });

test('SubagentStart is one of island\'s hooks', () => {
  assert.ok(hooks.EVENTS.includes('SubagentStart'));
});

test('a 0.4 connection upgrades itself and keeps everything else', () => {
  write(oldConnection(EXE));
  assert.strictEqual(hooks.status(EXE), 'partial');
  assert.strictEqual(hooks.upgrade(EXE), true);
  assert.strictEqual(hooks.status(EXE), 'on');
  const data = read();
  assert.strictEqual(data.theme, 'dark');
  assert.ok(data.hooks.Stop.some((g) => g.hooks.some((h) => h.command === foreign.command)));
});

test('hooks of another islandctl (a dev copy) are left alone', () => {
  write(oldConnection('C:\\other\\islandctl.exe'));
  const before = text();
  assert.strictEqual(hooks.upgrade(EXE), false);
  assert.strictEqual(text(), before);
});

test('a connection missing an old event is not repaired silently', () => {
  write(oldConnection(EXE, ['Stop']));
  const before = text();
  assert.strictEqual(hooks.upgrade(EXE), false);
  assert.strictEqual(text(), before);
});

test('nothing connected: nothing written', () => {
  write({ theme: 'dark' });
  assert.strictEqual(hooks.upgrade(EXE), false);
  assert.deepStrictEqual(read(), { theme: 'dark' });
});

test('PermissionRequest runs `ask`, synchronous with a 600 s timeout; the rest stay async', () => {
  write({ theme: 'dark' });
  hooks.connect(EXE);
  const data = read();
  const [ask] = ourEntries(data, 'PermissionRequest');
  assert.deepStrictEqual(ask, { type: 'command', command: EXE, args: ['ask'], timeout: 600 });
  assert.ok(!('async' in ask));
  for (const event of hooks.EVENTS.filter((e) => e !== 'PermissionRequest')) {
    assert.deepStrictEqual(ourEntries(data, event), [{ type: 'command', command: EXE, args: ['hook'], async: true, timeout: 10 }], event);
  }
  assert.strictEqual(hooks.status(EXE), 'on');
});

test('an `ask` entry counts as ours: disconnect removes it', () => {
  write({ theme: 'dark', hooks: { Stop: [{ hooks: [foreign] }] } });
  hooks.connect(EXE);
  hooks.disconnect();
  assert.deepStrictEqual(read(), { theme: 'dark', hooks: { Stop: [{ hooks: [foreign] }] } });
  assert.strictEqual(hooks.status(EXE), 'off');
});

test('wrap: the real status line runs after `islandctl status --tee`, every other property kept', () => {
  const sl = hooks.wrapStatusLine(EXE, realLine());
  assert.strictEqual(sl.command, `${HEAD} --tee | (\n${REAL}\n)`);
  assert.deepStrictEqual(Object.keys(sl), ['type', 'command', 'padding']);
  assert.deepStrictEqual(sl, { type: 'command', command: `"C:/x/islandctl.exe" status --tee | (\n${REAL}\n)`, padding: 0 });
  const back = hooks.unwrapStatusLine(sl);
  assert.strictEqual(back.ours, true);
  assert.deepStrictEqual(back.prev, realLine());
  assert.strictEqual(back.exe, 'C:/x/islandctl.exe');
});

test('wrap: no previous status line runs islandctl alone', () => {
  for (const prev of [null, undefined, { type: 'command' }, { type: 'command', command: '' }]) {
    const sl = hooks.wrapStatusLine(EXE, prev);
    assert.strictEqual(sl.command, HEAD);
    assert.strictEqual(sl.type, 'command');
    const back = hooks.unwrapStatusLine(sl);
    assert.strictEqual(back.ours, true);
    assert.strictEqual(back.prev, null);
  }
});

test('unwrap: a status line that is not ours is returned as it is', () => {
  const sl = realLine();
  assert.deepStrictEqual(hooks.unwrapStatusLine(sl), { ours: false, prev: sl, exe: null });
  assert.deepStrictEqual(hooks.unwrapStatusLine(undefined), { ours: false, prev: null, exe: null });
  // any islandctl.exe, any case, counts as ours
  const other = hooks.unwrapStatusLine({ type: 'command', command: '"D:/Dev/Island/ISLANDCTL.EXE" status --tee | (\necho hi\n)' });
  assert.strictEqual(other.ours, true);
  assert.strictEqual(other.prev.command, 'echo hi');
});

test('wrap: `$` and backticks in the path are escaped for bash, and unescaped again', () => {
  const exe = 'C:\\Users\\a$b`c\\islandctl.exe';
  const sl = hooks.wrapStatusLine(exe, null);
  assert.strictEqual(sl.command, '"C:/Users/a\\$b\\`c/islandctl.exe" status');
  assert.strictEqual(hooks.unwrapStatusLine(sl).exe, 'C:/Users/a$b`c/islandctl.exe');
});

test('connect + disconnect: the settings file is byte-identical', () => {
  write({ theme: 'dark', statusLine: realLine(), hooks: { Stop: [{ hooks: [foreign] }] }, model: 'opus' });
  const before = text();
  hooks.connect(EXE);
  assert.strictEqual(hooks.status(EXE), 'on');
  assert.deepStrictEqual(read().statusLine, hooks.wrapStatusLine(EXE, realLine()));
  hooks.disconnect();
  assert.strictEqual(text(), before);
  assert.strictEqual(hooks.status(EXE), 'off');
});

test('no status line before: none after disconnect', () => {
  write({ theme: 'dark' });
  const before = text();
  hooks.connect(EXE);
  assert.deepStrictEqual(read().statusLine, { type: 'command', command: HEAD });
  hooks.disconnect();
  assert.ok(!('statusLine' in read()));
  assert.strictEqual(text(), before);
});

test('connecting twice never wraps twice', () => {
  write({ theme: 'dark', statusLine: realLine() });
  const before = text();
  hooks.connect(EXE);
  hooks.connect(EXE);
  assert.strictEqual(read().statusLine.command, `${HEAD} --tee | (\n${REAL}\n)`);
  // a dev copy connecting over it doesn't wrap the installed one's wrapper either
  hooks.connect('C:\\dev\\islandctl.exe');
  assert.strictEqual(read().statusLine.command, `"C:/dev/islandctl.exe" status --tee | (\n${REAL}\n)`);
  hooks.disconnect();
  assert.strictEqual(text(), before);
});

test('a status line the user changed after connecting survives disconnect', () => {
  write({ theme: 'dark', statusLine: realLine() });
  hooks.connect(EXE);
  const data = read();
  data.statusLine = { type: 'command', command: 'echo mine' };
  write(data);
  hooks.disconnect();
  assert.deepStrictEqual(read(), { theme: 'dark', statusLine: { type: 'command', command: 'echo mine' } });
});

test('a 0.7 connection (PermissionRequest as hook, no wrapper) upgrades itself', () => {
  write(connection07(EXE));
  assert.strictEqual(hooks.status(EXE), 'partial');
  assert.strictEqual(hooks.upgrade(EXE), true);
  assert.strictEqual(hooks.status(EXE), 'on');
  const data = read();
  assert.deepStrictEqual(ourEntries(data, 'PermissionRequest'), [{ type: 'command', command: EXE, args: ['ask'], timeout: 600 }]);
  assert.deepStrictEqual(data.statusLine, hooks.wrapStatusLine(EXE, realLine()));
  assert.ok(data.hooks.Stop.some((g) => g.hooks.some((h) => h.command === foreign.command)));
  assert.strictEqual(hooks.upgrade(EXE), false, 'nothing left to upgrade');
  hooks.disconnect();
  assert.deepStrictEqual(read(), { theme: 'dark', statusLine: realLine(), hooks: { Stop: [{ hooks: [foreign] }] } });
});

test('status: partial when the wrapper or the hooks are missing, other for another copy', () => {
  write({ theme: 'dark', statusLine: realLine() });
  hooks.connect(EXE);
  const data = read();
  const wrapper = data.statusLine;
  delete data.statusLine;
  write(data);
  assert.strictEqual(hooks.status(EXE), 'partial');
  assert.strictEqual(hooks.upgrade(EXE), true);
  assert.strictEqual(hooks.status(EXE), 'on');

  write({ theme: 'dark', statusLine: wrapper });
  assert.strictEqual(hooks.status(EXE), 'partial');
  assert.strictEqual(hooks.upgrade(EXE), false);

  write({ theme: 'dark' });
  hooks.connect('C:\\other\\islandctl.exe');
  assert.strictEqual(hooks.status(EXE), 'other');
  assert.strictEqual(hooks.status('C:/other/ISLANDCTL.exe'), 'on');
  assert.strictEqual(hooks.status(), 'on');
});

// Claude Code runs the status line in Git Bash on Windows.
const gitBash = [process.env.CLAUDE_CODE_GIT_BASH_PATH, 'C:\\Program Files\\Git\\bin\\bash.exe']
  .find((p) => p && fs.existsSync(p));

test('the wrapped real status line is valid bash and passes its input on', { skip: !gitBash && 'Git Bash not found' }, () => {
  const { command } = hooks.wrapStatusLine(EXE, realLine());
  const syntax = spawnSync(gitBash, ['-n', '-c', command], { encoding: 'utf8' });
  assert.strictEqual(syntax.status, 0, syntax.stderr);
  // `cat` stands in for `islandctl status --tee`: the subshell gets the same input.
  const piped = command.replace(`${HEAD} --tee`, 'cat');
  assert.notStrictEqual(piped, command);
  const run = spawnSync(gitBash, ['-c', piped], { input: '{"model":{"display_name":"Opus"}}', encoding: 'utf8' });
  assert.strictEqual(run.status, 0, run.stderr);
  assert.strictEqual(run.stdout, 'Opus');
});
