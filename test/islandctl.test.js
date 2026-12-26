// islandctl.exe probe: what a hook event turns into on the pipe.
// Builds activity/bin/islandctl.exe with Windows' csc.exe when it is out of date.
const { test, before } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const net = require('net');
const { spawn, spawnSync } = require('child_process');
const { build, Ctl } = require('../activity/helper');

let exe;
before(async () => { exe = await build(); });

function probe(hook) {
  const r = spawnSync(exe, ['probe'], { input: JSON.stringify(hook), encoding: 'utf8' });
  const line = r.stdout.trim();
  return { line, m: JSON.parse(line) };
}

const base = { session_id: 's1', cwd: 'C:\\work\\island' };

test('SubagentStart forwards the agent id and type', () => {
  const { m } = probe({ ...base, hook_event_name: 'SubagentStart', agent_id: 'af44e017436eb004e', agent_type: 'Explore' });
  assert.strictEqual(m.agentId, 'af44e017436eb004e');
  assert.strictEqual(m.agent, 'Explore');
});

test('a report-back prompt sets notif and its text is not forwarded', () => {
  const { m, line } = probe({ ...base, hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>\n<task-id>x</task-id>' });
  assert.strictEqual(m.notif, 1);
  assert.ok(!line.includes('task-id'), line);
});

test('a typed prompt sets no notif and is not forwarded', () => {
  const { m, line } = probe({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'fix the bug' });
  assert.strictEqual(m.notif, undefined);
  assert.ok(!line.includes('fix the bug'), line);
});

test('Stop lists only running background subagents', () => {
  const { m } = probe({
    ...base,
    hook_event_name: 'Stop',
    background_tasks: [
      { id: 'ac85', type: 'subagent', status: 'running', description: 'Read "c.txt"', agent_type: 'Explore' },
      { id: 'sh1', type: 'shell', status: 'running', description: 'dev server' },
      { id: 'old', type: 'subagent', status: 'completed', agent_type: 'Plan' },
    ],
    session_crons: [],
  });
  assert.deepStrictEqual(m.bgAgents, ['ac85']);
});

test('Stop with no background tasks gives an empty list; without the field, none', () => {
  assert.deepStrictEqual(probe({ ...base, hook_event_name: 'Stop', background_tasks: [] }).m.bgAgents, []);
  assert.strictEqual(probe({ ...base, hook_event_name: 'Stop' }).m.bgAgents, undefined);
});

test('big nested tool input is still skipped', () => {
  const { m } = probe({
    ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', agent_id: 'a1',
    tool_input: { file_path: 'x', nested: [{ background_tasks: [{ id: 'nope', type: 'subagent', status: 'running' }] }] },
    tool_response: 'x'.repeat(200000),
  });
  assert.strictEqual(m.tool, 'Read');
  assert.strictEqual(m.agentId, 'a1');
  assert.strictEqual(m.bgAgents, undefined);
});

// Only ids no app on this machine has: a real one would bring a window to the
// front on the owner's screen.
function activate(aumid) {
  return spawnSync(exe, ['activate', aumid], { encoding: 'utf8' }).stdout;
}

test('activate an unknown packaged app id prints none', () => {
  assert.strictEqual(activate('NoSuchVendor.NoSuchApp_0000000000000!App'), 'none');
});

test('activate an unknown exe name prints none', () => {
  assert.strictEqual(activate('NoSuchApp.exe'), 'none');
});

test('Ctl.activate gives none for an empty or too long id without running the exe', async () => {
  const ctl = new Ctl({ exe });
  ctl.run = () => { throw new Error('ran the exe'); };
  assert.strictEqual(await ctl.activate(''), 'none');
  assert.strictEqual(await ctl.activate('x'.repeat(257)), 'none');
  assert.strictEqual(await ctl.activate(null), 'none');
});

test('Ctl.activate passes the exe answer through', async () => {
  assert.strictEqual(await new Ctl({ exe }).activate('NoSuchApp.exe'), 'none');
});

// ---- ask and status, against a fake island ------------------------------------
// ISLAND_PIPE points islandctl at a pipe of the test's own: the real island's
// pipe is never used, so nothing shows on screen.

function testPipe() {
  return `\\\\.\\pipe\\island-test-${crypto.randomBytes(6).toString('hex')}`;
}

// A fake island: every line islandctl sends is kept and handed to onLine(m, sock).
function fakeIsland(onLine = () => {}) {
  const pipe = testPipe();
  const lines = [];
  const waiting = [];
  const socks = new Set();
  const srv = net.createServer((sock) => {
    socks.add(sock);
    sock.on('close', () => socks.delete(sock));
    sock.on('error', () => {});
    sock.setEncoding('utf8');
    let buf = '';
    sock.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const m = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        lines.push(m);
        while (waiting.length) waiting.shift()(m);
        onLine(m, sock);
      }
    });
  });
  const firstLine = () => (lines.length ? Promise.resolve(lines[0]) : new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no line from islandctl')), 3000);
    waiting.push((m) => { clearTimeout(t); resolve(m); });
  }));
  const close = () => new Promise((resolve) => {
    for (const s of socks) s.destroy();
    srv.close(() => resolve());
  });
  return new Promise((resolve) => srv.listen(pipe, () => resolve({ pipe, lines, firstLine, close })));
}

// Runs islandctl with input on stdin: { stdout (Buffer), ms }.
function run(args, input, pipe) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const p = spawn(exe, args, { env: { ...process.env, ISLAND_PIPE: pipe }, windowsHide: true, timeout: 10000 });
    const out = [];
    p.stdout.on('data', (d) => out.push(d));
    p.on('error', reject);
    p.on('close', () => resolve({ stdout: Buffer.concat(out), ms: Date.now() - t0 }));
    p.stdin.end(input);
  });
}

function permission(tool, toolInput, suggestions) {
  const hook = { session_id: 's1', cwd: 'C:\\work\\island', hook_event_name: 'PermissionRequest', permission_mode: 'default', tool_name: tool };
  if (toolInput !== undefined) hook.tool_input = toolInput;
  if (suggestions !== undefined) hook.permission_suggestions = suggestions;
  return hook;
}

// islandctl ask; the fake island answers reply(m), or closes the connection
// when that is null. Returns the question sent and what islandctl printed.
async function ask(hook, reply = () => null) {
  const island = await fakeIsland((m, sock) => {
    const a = reply(m);
    if (a == null) sock.end();
    else sock.end(JSON.stringify({ id: m.ask, answer: a }) + '\n');
  });
  try {
    const r = await run(['ask'], JSON.stringify(hook), island.pipe);
    return { m: island.lines[0], out: r.stdout.toString('utf8') };
  } finally {
    await island.close();
  }
}

const ALLOW = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}';
const npmRule = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'localSettings' };
const bash = permission('Bash', { command: 'npm test', description: 'Run the tests' },
  [npmRule, { type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);

test('ask: allow', async () => {
  assert.strictEqual((await ask(bash, () => 'allow')).out, ALLOW);
});

test('ask: always passes the first suggestion back as updatedPermissions', async () => {
  const { out } = await ask(bash, () => 'always');
  const o = JSON.parse(out).hookSpecificOutput;
  assert.strictEqual(o.hookEventName, 'PermissionRequest');
  assert.deepStrictEqual(o.decision, { behavior: 'allow', updatedPermissions: [npmRule] });
});

test('ask: always without a suggestion is no answer', async () => {
  assert.strictEqual((await ask(permission('Bash', { command: 'ls' }), () => 'always')).out, '');
});

test('ask: always with a suggestion the island does not offer is no answer', async () => {
  const suggestions = [{ type: 'removeRules', rules: [{ toolName: 'Bash' }], behavior: 'deny', destination: 'session' }];
  assert.strictEqual((await ask(permission('Bash', { command: 'ls' }, suggestions), () => 'always')).out, '');
});

test('ask: deny', async () => {
  const { out } = await ask(bash, () => 'deny');
  assert.strictEqual(out, '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied from the island."}}}');
});

test('ask: an unknown answer prints nothing', async () => {
  assert.strictEqual((await ask(bash, () => 'maybe')).out, '');
});

test('ask: replies for other questions and bad lines are skipped', async () => {
  const island = await fakeIsland((m, sock) => {
    sock.write('{"id":"0000000000000000","answer":"deny"}\n');
    sock.write('not json\n');
    sock.end(JSON.stringify({ id: m.ask, answer: 'allow' }) + '\n');
  });
  try {
    assert.strictEqual((await run(['ask'], JSON.stringify(bash), island.pipe)).stdout.toString('utf8'), ALLOW);
  } finally {
    await island.close();
  }
});

test('ask: the island closing without a reply prints nothing', async () => {
  const { m, out } = await ask(bash, () => null);
  assert.ok(m, 'the question was sent');
  assert.strictEqual(out, '');
});

test('ask: no island prints nothing, quickly', async () => {
  const r = await run(['ask'], JSON.stringify(bash), testPipe());
  assert.strictEqual(r.stdout.length, 0);
  assert.ok(r.ms < 2000, `${r.ms} ms`);
});

// islandctl's Claude is the first non-shell process above it: here a node
// process that starts it detached (outside node's kill-on-close job) and exits.
test('ask: stops when its Claude goes away, which closes the connection', async () => {
  let closed;
  const gone = new Promise((resolve) => { closed = resolve; });
  const island = await fakeIsland((m, sock) => sock.on('close', closed));
  let pid = 0;
  try {
    const parent = spawn(process.execPath, ['-e', `
      const p = require('child_process').spawn(process.argv[1], ['ask'], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
      p.stdin.end(process.argv[2]);
      process.stdout.write(String(p.pid));
      setTimeout(() => process.exit(0), 1000);
    `, exe, JSON.stringify(bash)], { env: { ...process.env, ISLAND_PIPE: island.pipe }, windowsHide: true });
    parent.stdout.on('data', (d) => { pid = Number(d); });
    const t0 = Date.now();
    await Promise.race([gone, new Promise((_, reject) => setTimeout(() => reject(new Error('still connected')), 5000))]);
    assert.ok(Date.now() - t0 >= 900, 'stopped only after its Claude did');
    assert.strictEqual(island.lines.length, 1);
  } finally {
    if (pid) try { process.kill(pid); } catch { /* already gone */ }
    await island.close();
  }
});

test('ask: the question carries the hook fields plus ask, act, desc and always', async () => {
  const { m } = await ask({ ...bash, agent_id: 'a1', agent_type: 'Explore' });
  assert.strictEqual(m.v, 1);
  assert.strictEqual(m.src, 'claude');
  assert.strictEqual(m.event, 'PermissionRequest');
  assert.strictEqual(m.session, 's1');
  assert.strictEqual(m.cwd, 'C:\\work\\island');
  assert.strictEqual(m.tool, 'Bash');
  assert.strictEqual(m.agentId, 'a1');
  assert.strictEqual(m.agent, 'Explore');
  assert.match(m.ask, /^[0-9a-f]{16}$/);
  assert.strictEqual(m.act, 'npm test');
  assert.strictEqual(m.desc, 'Run the tests');
  assert.strictEqual(m.always, 'Bash(npm test:*) in this project');
  assert.strictEqual(typeof m.pid, 'number');
  assert.strictEqual(typeof m.hwnd, 'number');
  assert.strictEqual(typeof m.t, 'number');
});

test('ask: every question gets its own id', async () => {
  const a = (await ask(bash)).m.ask;
  const b = (await ask(bash)).m.ask;
  assert.notStrictEqual(a, b);
});

test('ask: act keeps line breaks; longer than 2000 characters is cut', async () => {
  const two = (await ask(permission('Bash', { command: 'echo a\r\nrm -rf x\tb' }))).m;
  assert.strictEqual(two.act, 'echo a\r\nrm -rf x\tb');
  assert.strictEqual(two.cut, undefined);
  const long = (await ask(permission('Bash', { command: 'x'.repeat(2001) }))).m;
  assert.strictEqual(long.act, 'x'.repeat(2000));
  assert.strictEqual(long.cut, 1);
  assert.strictEqual((await ask(permission('PowerShell', { command: 'Get-Item .' }))).m.act, 'Get-Item .');
});

test('ask: act for Edit, MultiEdit, Write, NotebookEdit, WebFetch and WebSearch', async () => {
  const act = async (tool, input) => (await ask(permission(tool, input))).m.act;
  // An edit shows the file and the whole change, a write the file and its content
  assert.strictEqual(await act('Edit', { file_path: 'C:\\work\\a.js', old_string: 'a\r\nb', new_string: 'c' }), 'C:\\work\\a.js\n- a\n- b\n+ c');
  assert.strictEqual(await act('Edit', { file_path: 'C:\\a.js', old_string: 'x', new_string: 'y', replace_all: true }), 'C:\\a.js\n- x\n+ y\n(every occurrence)');
  assert.strictEqual(await act('MultiEdit', { file_path: 'C:\\a.js', edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'p', new_string: 'q', replace_all: true }] }),
    'C:\\a.js\n- x\n+ y\n- p\n+ q\n(every occurrence)');
  assert.strictEqual(await act('Write', { file_path: 'C:\\work\\b.md', content: 'hi\nthere' }), 'C:\\work\\b.md\nhi\nthere');
  assert.deepStrictEqual(JSON.parse(await act('NotebookEdit', { notebook_path: 'C:\\n.ipynb', new_source: 'x' })), { notebook_path: 'C:\\n.ipynb', new_source: 'x' });
  assert.strictEqual(await act('WebFetch', { prompt: 'summary', url: 'https://example.com/a?b=1' }), 'https://example.com/a?b=1');
  assert.strictEqual(await act('WebSearch', { query: 'electron pipes' }), 'electron pipes');
});

test('ask: act for another tool is its whole input; desc only when a string', async () => {
  const input = { limit: 3, nested: { path: 'no' }, path: 'C:\\x.txt', description: 5 };
  const { m } = await ask(permission('mcp__files__read', input));
  assert.deepStrictEqual(JSON.parse(m.act), input);
  assert.strictEqual(m.desc, '');
  assert.strictEqual((await ask(permission('Mystery'))).m.act, '');
});

test('ask: the always label', async () => {
  const label = async (suggestions) => (await ask(permission('Bash', { command: 'ls' }, suggestions))).m.always;
  // Exactly what gets applied: every rule or folder, and where Claude keeps it
  assert.strictEqual(await label([{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }, { toolName: 'Read' }], behavior: 'allow', destination: 'localSettings' }]), 'Bash(npm test:*), Read in this project');
  assert.strictEqual(await label([{ type: 'addRules', rules: [{ toolName: 'WebFetch' }], behavior: 'allow', destination: 'session' }]), 'WebFetch for this session');
  assert.strictEqual(await label([{ type: 'addRules', rules: [{ toolName: 'Read' }], behavior: 'allow', destination: 'userSettings' }]), 'Read in every project');
  assert.strictEqual(await label([{ type: 'addRules', rules: [{ toolName: 'Read' }], behavior: 'allow', destination: 'projectSettings' }]), 'Read in this project (shared)');
  assert.strictEqual(await label([{ type: 'addDirectories', directories: ['C:\\work\\island', 'D:\\data'], destination: 'session' }]), 'files in C:\\work\\island, D:\\data for this session');
  assert.strictEqual(await label([{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]), 'file edits for this session');
  // Not offered: nothing, other types, other modes, no behavior, a rule without a tool,
  // an unknown destination, too many items, too long, hidden characters
  assert.strictEqual(await label([]), '');
  assert.strictEqual(await label(undefined), '');
  assert.strictEqual(await label([{ type: 'removeRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }]), '');
  assert.strictEqual(await label([{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }]), '');
  assert.strictEqual(await label([{ type: 'addRules', rules: [{ toolName: 'Read' }], destination: 'session' }]), '');
  assert.strictEqual(await label([{ type: 'addRules', rules: [{ toolName: 'Read' }, { ruleContent: 'x' }], behavior: 'allow', destination: 'session' }]), '');
  assert.strictEqual(await label([{ type: 'addRules', rules: [{ toolName: 'Read' }], behavior: 'allow', destination: 'cliArg' }]), '');
  assert.strictEqual(await label([{ type: 'addRules', rules: Array.from({ length: 11 }, () => ({ toolName: 'Read' })), behavior: 'allow', destination: 'session' }]), '');
  assert.strictEqual(await label([{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'x'.repeat(150) }], behavior: 'allow', destination: 'session' }]), '');
  assert.strictEqual(await label([{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls\u202e:*' }], behavior: 'allow', destination: 'session' }]), '');
  assert.strictEqual(await label([{ type: 'addDirectories', directories: ['C:\\a\nD:\\b'], destination: 'session' }]), '');
});

test('ask: a cut command is never allowed, only denied', async () => {
  const long = permission('Bash', { command: 'x'.repeat(2001) }, [npmRule]);
  assert.strictEqual((await ask(long, () => 'allow')).out, '');
  assert.strictEqual((await ask(long, () => 'always')).out, '');
  assert.match((await ask(long, () => 'deny')).out, /"behavior":"deny"/);
});

test('ask: always with a label the island does not offer is no answer', async () => {
  const suggestions = [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }];
  assert.strictEqual((await ask(permission('Bash', { command: 'ls' }, suggestions), () => 'always')).out, '');
});

const statusInput = Buffer.from(JSON.stringify({
  session_id: 's1',
  model: { id: 'claude-opus', display_name: 'Opus "é" ✓' },
  workspace: { current_dir: 'C:\\work\\café' },
  rate_limits: {
    five_hour: { used_percentage: 42.5, resets_at: 1796000000 },
    seven_day: { used_percentage: 18, resets_at: 1796500000 },
  },
}, null, 1) + '\n', 'utf8');

test('status --tee: stdout is the input byte for byte, and the usage goes to the island', async () => {
  const island = await fakeIsland();
  try {
    const r = await run(['status', '--tee'], statusInput, island.pipe);
    assert.ok(r.stdout.equals(statusInput), r.stdout.toString('utf8'));
    const m = await island.firstLine();
    assert.strictEqual(typeof m.t, 'number');
    assert.deepStrictEqual({ ...m, t: 0 }, {
      v: 1, src: 'claude', event: 'Usage', session: 's1',
      five: { p: 42.5, r: 1796000000 }, week: { p: 18, r: 1796500000 }, t: 0,
    });
  } finally {
    await island.close();
  }
});

test('status: no five or week without rate_limits, and only the window that is there', async () => {
  const island = await fakeIsland();
  try {
    await run(['status'], JSON.stringify({ session_id: 's2', model: {} }), island.pipe);
    const m = await island.firstLine();
    assert.strictEqual(m.event, 'Usage');
    assert.strictEqual(m.session, 's2');
    assert.ok(!('five' in m) && !('week' in m), JSON.stringify(m));
  } finally {
    await island.close();
  }
  const island2 = await fakeIsland();
  try {
    await run(['status'], JSON.stringify({ session_id: 's3', rate_limits: { seven_day: { used_percentage: 7, resets_at: 1796500000.4 } } }), island2.pipe);
    const m = await island2.firstLine();
    assert.ok(!('five' in m), JSON.stringify(m));
    assert.deepStrictEqual(m.week, { p: 7, r: 1796500000 });
  } finally {
    await island2.close();
  }
});

test('status without --tee prints nothing', async () => {
  const island = await fakeIsland();
  try {
    const r = await run(['status'], statusInput, island.pipe);
    assert.strictEqual(r.stdout.length, 0);
    assert.strictEqual((await island.firstLine()).event, 'Usage');
  } finally {
    await island.close();
  }
});

test('status --tee with no island still tees, quickly', async () => {
  const r = await run(['status', '--tee'], statusInput, testPipe());
  assert.ok(r.stdout.equals(statusInput));
  assert.ok(r.ms < 2000, `${r.ms} ms`);
});

// The Store build asks for borderless screen capture at start. Outside a package
// Windows 11 allows it at once; Windows 10 has no such API.
test('borderless prints one of the known answers', async () => {
  const r = spawnSync(exe, ['borderless'], { encoding: 'utf8', timeout: 65000 });
  assert.ok(['Allowed', 'unsupported'].includes(r.stdout.trim()), r.stdout);
  assert.ok(['Allowed', 'unsupported'].includes(await new Ctl({ exe }).borderless()));
});

// Whether droplet runs (the Control Center tab in settings).
test('running finds a program by its exe name, in this session', async () => {
  const me = require('path').basename(process.execPath, '.exe');
  const ctl = new Ctl({ exe });
  assert.strictEqual(await ctl.running(me), true);
  assert.strictEqual(await ctl.running('no-such-program'), false);
  for (const bad of ['', 'a b', '..\\x', 'x'.repeat(41), undefined]) assert.strictEqual(await ctl.running(bad), false);
});
