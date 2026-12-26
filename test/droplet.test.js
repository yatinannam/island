// droplet's side of the pipe (activity/droplet.js, activity/hub.js): what counts
// as one of its lines, and that the pipe's two users don't touch each other.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { Hub } = require('../activity/hub');
const droplet = require('../activity/droplet');

const ctl = { state: async () => ({ quns: 5, dnd: 0, fg: 0, fgRoot: 0 }), focus: async () => true };
const NOW = 1798131600000;
const msg = (over = {}) => ({ v: 1, src: 'droplet', event: 'Connection', kind: 'wifi', name: 'Home_5G', connected: true, t: NOW, ...over });
const parse = (over) => droplet.parseConnection(JSON.stringify(msg(over)), NOW);

// ---- one line ------------------------------------------------------------------

test('a line as droplet sends it', () => {
  assert.deepStrictEqual(parse(), { kind: 'wifi', name: 'Home_5G', connected: true });
  assert.deepStrictEqual(parse({ kind: 'bt', name: 'Headphones', connected: false }), { kind: 'bt', name: 'Headphones', connected: false });
  assert.deepStrictEqual(parse({ later: { x: 1 } }), { kind: 'wifi', name: 'Home_5G', connected: true }, 'unknown fields are ignored');
});

test('every field is checked, and a wrong one drops the line', () => {
  for (const over of [
    { v: 2 }, { v: '1' }, { v: undefined }, { src: 'claude' }, { src: 'Droplet' }, { event: 'connection' }, { event: 'Stop' },
    { kind: 'usb' }, { kind: 'constructor' }, { kind: ['wifi'] }, { connected: 1 }, { connected: 'true' }, { connected: undefined },
    { name: '' }, { name: '   ' }, { name: 5 }, { name: null }, { name: ['a'] }, { name: 'x'.repeat(249) },
    { t: NOW - 60001 }, { t: NOW + 60001 }, { t: String(NOW) }, { t: undefined }, { t: null },
  ]) assert.strictEqual(parse(over), null, JSON.stringify(over));
  for (const line of ['', 'null', '[]', '7', '{"v":1', '"droplet"']) assert.strictEqual(droplet.parseConnection(line, NOW), null, line);
  assert.strictEqual(parse({ pad: 'x'.repeat(4096) }), null, 'too long');
});

test('names are cut to 60 whole characters', () => {
  assert.strictEqual(parse({ name: 'n'.repeat(100) }).name, 'n'.repeat(60));
  assert.strictEqual(parse({ name: '🎧'.repeat(70) }).name, '🎧'.repeat(60));
  assert.strictEqual(parse({ name: '  Cafe  ' }).name, 'Cafe');
});

test('only a real src field makes a line droplet\'s', () => {
  assert.ok(droplet.isLine('{"v":1,"src":"droplet"}'));
  assert.ok(droplet.isLine('{"src" : "droplet"}'));
  assert.ok(!droplet.isLine(JSON.stringify({ src: 'claude', cwd: 'C:\\droplet', act: '{"src":"droplet"}' })));
});

test('installed is asked by its link', () => {
  const asked = [];
  const app = (name) => ({ getApplicationNameForProtocol: (u) => { asked.push(u); return name; } });
  assert.strictEqual(droplet.installed(app('droplet')), true);
  assert.strictEqual(droplet.installed(app('')), false);
  assert.deepStrictEqual(asked, ['prahaar-droplet://', 'prahaar-droplet://']);
});

// ---- peeks ---------------------------------------------------------------------------

const tick = () => new Promise((r) => { setImmediate(r); });
// A listening hub without a pipe or timers; `now` moves by hand (hub.tick reads Date.now).
function peekHub(t, state = { quns: 5, dnd: 0, fg: 0, fgRoot: 0 }) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const hub = new Hub({ ctl: { state: async () => state, focus: async () => true } });
  hub.server = { close() {} };
  hub.sources = { claude: true, droplet: true };
  const peeks = [], banners = [];
  hub.on('peek', (p) => peeks.push(p && [p.kind, p.label]));
  hub.on('banner', (p) => banners.push([p.kind, p.label]));
  const pass = async (ms) => {
    for (let left = ms; left > 0; left -= 250) { t.mock.timers.tick(250); hub.tick(); await tick(); await tick(); }
  };
  return { hub, state, peeks, banners, pass };
}
const wifi = (name, connected = true) => ({ kind: 'wifi', name, connected });
const bt = (name, connected = true) => ({ kind: 'bt', name, connected });
const claude = (hub, event, extra = {}) => hub.onLine(JSON.stringify({ v: 1, src: 'claude', session: 's1', cwd: 'C:\\w\\api', event, t: Date.now(), ...extra }));

test('a connection peeks for 2.5 s, silently, and can be clicked away', async (t) => {
  const { hub, peeks, pass } = peekHub(t);
  let last;
  hub.on('peek', (p) => { if (p) last = p; });
  hub.onConnection(wifi('Home_5G'));
  await pass(2250);
  assert.deepStrictEqual(peeks, [['connected', 'Home_5G']]);
  assert.deepStrictEqual([last.icon, last.chime, hub.openPage], ['wifi', false, 0], 'the island opens on Music from it');
  await pass(500);
  assert.deepStrictEqual(peeks, [['connected', 'Home_5G'], null]);
  await pass(1000);
  hub.onConnection(bt('Headphones', false));
  await pass(500);
  assert.deepStrictEqual(peeks[2], ['disconnected', 'Headphones']);
  await hub.jump(last.session);
  assert.strictEqual(peeks[3], null);
  await pass(1000);
  assert.strictEqual(peeks.length, 4);
});

test('only the latest about a device; Wi-Fi is one device', async (t) => {
  const { hub, state, peeks, pass } = peekHub(t, { quns: 3, dnd: 0, fg: 0, fgRoot: 0 });
  hub.onConnection(wifi('Home_5G', false));
  hub.onConnection(bt('Headphones'));
  hub.onConnection(bt('Mouse'));
  hub.onConnection(wifi('Library_WiFi'));
  hub.onConnection(bt('Headphones', false));
  state.quns = 5;
  await pass(20000);
  assert.deepStrictEqual(peeks.filter(Boolean), [['connected', 'Mouse'], ['connected', 'Library_WiFi'], ['disconnected', 'Headphones']]);
});

test('newer news about the device that shows changes the peek in place, for its full time', async (t) => {
  const { hub, peeks, pass } = peekHub(t);
  hub.onConnection(wifi('Home_5G', false));
  await pass(2000);
  let asked = 0;
  hub.ctl = { state: async () => { asked++; return { quns: 5, dnd: 0 }; } };
  hub.onConnection(wifi('Home_5G'));
  await tick();
  assert.deepStrictEqual(peeks, [['disconnected', 'Home_5G'], ['connected', 'Home_5G']], 'at once, never retracted in between');
  assert.strictEqual(asked, 1, 'fullscreen and Do Not Disturb, as for a new peek');
  await pass(2250);
  assert.strictEqual(peeks.length, 2);
  await pass(500);
  assert.deepStrictEqual(peeks.slice(2), [null]);
  assert.strictEqual(hub.queue.length, 0);
});

test('another device waits its turn, then comes right after the gap', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
  const hub = new Hub({ ctl });
  hub.server = { close() {} };
  hub.sources = { claude: true, droplet: true };
  const peeks = [];
  hub.on('peek', (p) => peeks.push([p && p.label, Date.now() - NOW]));
  hub.onConnection(bt('Mouse'));
  await tick();
  hub.onConnection(bt('Headphones'));
  await tick();
  assert.deepStrictEqual(peeks, [['Mouse', 0]]);
  t.mock.timers.tick(2500);
  hub.tick(); // the only tick: the next peek doesn't need another one
  t.mock.timers.tick(350);
  await tick();
  assert.deepStrictEqual(peeks.slice(1), [[null, 2500], ['Headphones', 2850]]);
});

test('Claude\'s finished peek keeps its 5 s', async (t) => {
  const { hub, peeks, pass } = peekHub(t);
  claude(hub, 'UserPromptSubmit');
  await pass(12000);
  claude(hub, 'Stop');
  await pass(4750);
  assert.deepStrictEqual(peeks, [['finished', 'api']]);
  await pass(500);
  assert.deepStrictEqual(peeks.slice(1), [null]);
});

test('the page: a dot of its own beside the word, and 2.5 s for the banner as for the peek', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const html = read('island.html'), view = read('activity-view.js'), hub = read('activity/hub.js');
  assert.match(html, /<i class="link-dot">.*<\/i>\s*<span class="pill-status"/);
  assert.match(html, /\.off \.link-dot \{ color: var\(--link-down\)/);
  assert.strictEqual(html.match(/--link-up: #/g).length, 2, 'dark and light');
  assert.strictEqual(view.match(/CONNECTION_MS = (\d+)/)[1], hub.match(/CONNECTION_PEEK_MS = (\d+)/)[1]);
  assert.strictEqual(view.match(/ BANNER_MS = (\d+)/)[1], hub.match(/ BANNER_MS = (\d+)/)[1]);
});

test('at most three wait', async (t) => {
  const { hub } = peekHub(t, { quns: 3, dnd: 0, fg: 0, fgRoot: 0 });
  for (const n of ['A', 'B', 'C', 'D', 'E']) hub.onConnection(bt(n));
  assert.deepStrictEqual(hub.queue.map((q) => q.conn.name), ['C', 'D', 'E']);
});

test('fullscreen, Do Not Disturb and lock hold it; after 10 s it is dropped', async (t) => {
  for (const [hold, release] of [
    [(h, s) => { s.quns = 3; }, (h, s) => { s.quns = 5; }],
    [(h, s) => { s.dnd = 1; }, (h, s) => { s.dnd = 0; }],
    [(h) => h.setLocked(true), (h) => h.setLocked(false)],
  ]) {
    t.mock.timers.reset();
    const { hub, state, peeks, pass } = peekHub(t);
    hold(hub, state);
    hub.onConnection(wifi('Home_5G'));
    await pass(5000);
    assert.deepStrictEqual(peeks, []);
    release(hub, state);
    await pass(2250);
    assert.deepStrictEqual(peeks, [['connected', 'Home_5G']], 'soon enough: shown');
    await pass(5000);
    hold(hub, state);
    hub.onConnection(wifi('Home_5G', false));
    await pass(11000);
    release(hub, state);
    await pass(5000);
    assert.strictEqual(peeks.filter(Boolean).length, 1, 'too late: dropped');
    assert.strictEqual(hub.queue.length, 0);
  }
});

test('Claude needing you removes it at once, and nothing about connections shows until it is settled', async (t) => {
  const { hub, peeks, pass } = peekHub(t);
  claude(hub, 'UserPromptSubmit');
  hub.onConnection(wifi('Home_5G'));
  await pass(500);
  claude(hub, 'Notification', { ntype: 'permission_prompt' });
  assert.deepStrictEqual(peeks, [['connected', 'Home_5G'], null], 'gone in the same moment');
  await pass(1000);
  assert.deepStrictEqual(peeks[2], ['permission', 'api']);
  hub.onConnection(bt('Headphones'));
  await pass(9000);
  assert.strictEqual(peeks.length, 3, 'a needs-you peek does not give way to it');
  claude(hub, 'PostToolUse', { tool: 'Bash' });
  await pass(750);
  assert.deepStrictEqual(peeks.slice(3), [null, ['connected', 'Headphones']]);
});

test('a question that has not peeked yet counts too', async (t) => {
  const { hub, peeks, pass } = peekHub(t);
  const sock = { once() {}, end() {}, destroy() {} };
  hub.onConnection(wifi('Home_5G'));
  await pass(500);
  hub.onLine(JSON.stringify({ v: 1, src: 'claude', session: 's1', cwd: 'C:\\w\\api', event: 'PermissionRequest', tool: 'Bash', act: 'ls', ask: '0123456789abcdef', t: Date.now() }), sock);
  assert.deepStrictEqual(peeks, [['connected', 'Home_5G'], null]);
  hub.onConnection(bt('Headphones'));
  await pass(5000);
  assert.strictEqual(peeks.length, 2);
  hub.answer('0123456789abcdef', 'deny');
  await pass(1000);
  assert.deepStrictEqual(peeks[2], ['connected', 'Headphones']);
});

test('Claude\'s finished peek goes first', async (t) => {
  const { hub, peeks, pass } = peekHub(t);
  claude(hub, 'UserPromptSubmit');
  await pass(12000);
  hub.nextAt = Date.now() + 500;
  hub.onConnection(wifi('Home_5G'));
  claude(hub, 'Stop');
  await pass(3000);
  assert.deepStrictEqual(peeks, [['finished', 'api']]);
  await pass(4000);
  assert.deepStrictEqual(peeks.slice(1), [null, ['connected', 'Home_5G']]);
});

test('island open: a banner, but not while Claude waits; nothing is left for later', async (t) => {
  const { hub, peeks, banners, pass } = peekHub(t);
  hub.setIslandOpen(true);
  hub.onConnection(wifi('Home_5G'));
  await pass(500);
  assert.deepStrictEqual(banners, [['connected', 'Home_5G']]);
  claude(hub, 'Notification', { ntype: 'permission_prompt' });
  await pass(500);
  hub.onConnection(bt('Headphones'));
  await pass(500);
  assert.deepStrictEqual(banners.map((b) => b[0]), ['connected', 'permission']);
  assert.ok(!hub.queue.some((q) => q.conn));
  assert.deepStrictEqual(peeks, []);
});

test('switching one source off takes only its own peek away', async (t) => {
  const { hub, peeks, pass } = peekHub(t);
  hub.start = () => {}; // already listening
  hub.onConnection(wifi('Home_5G'));
  await pass(500);
  hub.setSources({ claude: false, droplet: true });
  assert.strictEqual(peeks.length, 1);
  hub.setSources({ claude: true, droplet: false });
  assert.deepStrictEqual(peeks, [['connected', 'Home_5G'], null]);
  assert.strictEqual(hub.queue.length, 0);
});

// ---- what counts as "Claude waits" -----------------------------------------------------

// A permission prompt with its open `islandctl ask`; close() is Claude ending the hook.
function ask(hub, id = '0123456789abcdef', extra = {}) {
  let closed;
  const sock = { once(_e, fn) { closed = fn; }, end() { this.ended = true; }, destroy() { this.destroyed = true; } };
  hub.onLine(JSON.stringify({ v: 1, src: 'claude', session: 's1', cwd: 'C:\\w\\api', event: 'PermissionRequest', tool: 'Bash', act: 'npm test', ask: id, t: Date.now(), ...extra }), sock);
  return { sock, close: () => closed() };
}
const shows = async ({ hub, peeks, pass }) => {
  hub.onConnection(bt('Headphones'));
  await pass(1000);
  return JSON.stringify(peeks.at(-1)) === '["connected","Headphones"]';
};

test('answered in the terminal: over at once, without waiting for the tool to end', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  const q = ask(h.hub);
  await h.pass(6000);
  claude(h.hub, 'Notification', { ntype: 'permission_prompt' });
  await h.pass(500);
  assert.strictEqual(h.hub.claudeWaits, true);
  assert.strictEqual(await shows(h), false);
  q.close(); // allowed or refused there; no event follows for a long command, or after a refusal
  assert.deepStrictEqual([h.hub.claudeWaits, h.hub.list()[0].state], [false, 'working']);
  assert.strictEqual(await shows(h), true);
});

test('answered in the terminal just before Claude\'s late notification: that one does not count', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  const q = ask(h.hub);
  const sent = Date.now() + 4000;
  await h.pass(5000);
  q.close();
  claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: sent });
  assert.strictEqual(h.hub.claudeWaits, false);
  await h.pass(250);
  claude(h.hub, 'Notification', { ntype: 'permission_prompt' }); // a new prompt does
  assert.strictEqual(h.hub.claudeWaits, true);
});

test('answered on the island: the result stays a moment, then a connection may show', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  ask(h.hub);
  claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: Date.now() + 1 });
  await h.pass(500);
  assert.strictEqual(h.hub.answer('0123456789abcdef', 'allow'), true);
  assert.strictEqual(h.hub.claudeWaits, false);
  h.hub.onConnection(bt('Headphones'));
  await h.pass(1000);
  assert.deepStrictEqual(h.peeks, [['permission', 'api']], 'the answer keeps its second');
  await h.pass(1500);
  assert.deepStrictEqual(h.peeks.slice(1), [null, ['connected', 'Headphones']]);
});

test('without news of a connection an answered peek stays as before', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  ask(h.hub);
  claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: Date.now() + 1 });
  await h.pass(500);
  h.hub.answer('0123456789abcdef', 'allow');
  await h.pass(20000);
  assert.deepStrictEqual(h.peeks, [['permission', 'api']]);
});

test('two questions of one session: waiting until the last is answered', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  const a = ask(h.hub, '00000000000000aa');
  const b = ask(h.hub, '00000000000000bb', { agentId: 'x1', agent: 'Explore' });
  a.close();
  assert.strictEqual(h.hub.claudeWaits, true);
  b.close();
  assert.strictEqual(h.hub.claudeWaits, false);
});

test('islandctl giving up after 600 s is not an answer: the prompt still waits', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  const q = ask(h.hub);
  claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: Date.now() + 1 });
  t.mock.timers.tick(600 * 1000);
  q.close();
  assert.deepStrictEqual([h.hub.claudeWaits, h.hub.list()[0].state], [true, 'needs']);
});

test('a session closed, gone or removed from the list leaves nothing waiting, its subagents\' questions included', async (t) => {
  for (const end of [
    (hub) => claude(hub, 'SessionEnd'),
    (hub) => { hub.sessions.get('s1').pid = 2 ** 30; hub.sweep(); },
    (hub) => hub.dismiss('s1', true),
  ]) {
    t.mock.timers.reset();
    const h = peekHub(t);
    claude(h.hub, 'UserPromptSubmit');
    const q = ask(h.hub, '00000000000000cc', { agentId: 'x1', agent: 'Explore' });
    claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: Date.now() + 1 });
    assert.strictEqual(h.hub.claudeWaits, true);
    end(h.hub);
    assert.deepStrictEqual([h.hub.claudeWaits, h.hub.questions.size, q.sock.destroyed], [false, 0, true]);
    assert.strictEqual(await shows(h), true);
  }
});

test('a dialog without an open connection counts until its peek is clicked or dismissed', async (t) => {
  for (const act of [(hub) => hub.jump('s1'), (hub) => hub.dismiss('s1', false)]) {
    t.mock.timers.reset();
    const h = peekHub(t);
    claude(h.hub, 'UserPromptSubmit');
    claude(h.hub, 'Notification', { ntype: 'elicitation_dialog' });
    await h.pass(500);
    assert.strictEqual(await shows(h), false);
    await act(h.hub); // then stopped with Esc in the terminal: no event ever comes
    assert.strictEqual(h.hub.list()[0].state, 'needs');
    assert.strictEqual(await shows(h), true);
  }
});

test('a dismissed permission peek whose question is still open keeps connections away', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  ask(h.hub);
  claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: Date.now() + 1 });
  await h.pass(500);
  h.hub.dismiss('s1', false);
  assert.strictEqual(await shows(h), false);
});

// ---- several of Claude's prompts at once -------------------------------------------------

test('a needs-you peek does not give way to one already answered on the island', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  claude(h.hub, 'UserPromptSubmit', { session: 's2', cwd: 'C:\\w\\web' });
  ask(h.hub);
  claude(h.hub, 'Notification', { session: 's2', ntype: 'elicitation_dialog', t: Date.now() + 1 });
  await h.pass(500);
  claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: Date.now() + 1 });
  assert.strictEqual(h.hub.answer('0123456789abcdef', 'allow'), true); // before its peek's turn
  await h.pass(20000);
  assert.deepStrictEqual(h.peeks, [['question', 'web']], 'it stays up');
});

test('answering a subagent leaves an older prompt that islandctl gave up on', async (t) => {
  for (const notified of [false, true]) { // with and without Claude's notification about the subagent
    for (const here of [true, false]) {
      t.mock.timers.reset();
      const h = peekHub(t);
      claude(h.hub, 'UserPromptSubmit');
      const old = ask(h.hub);
      claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: Date.now() + 1 });
      t.mock.timers.tick(600 * 1000);
      old.close();
      const sub = ask(h.hub, '00000000000000cc', { agentId: 'x1', agent: 'Explore', tool: 'Read' });
      await h.pass(6000);
      if (notified) claude(h.hub, 'Notification', { ntype: 'permission_prompt' });
      if (here) h.hub.answer('00000000000000cc', 'allow'); else sub.close();
      const what = `notified ${notified}, here ${here}`;
      const s = h.hub.list()[0];
      assert.deepStrictEqual([h.hub.claudeWaits, s.state, s.tool], [true, 'needs', 'Bash'], what);
      assert.notStrictEqual(s.agents[0].state, 'needs', what);
      assert.strictEqual(await shows(h), false, what);
      claude(h.hub, 'PostToolUse', { agentId: 'x1', tool: 'Read' });
      assert.strictEqual(h.hub.list()[0].state, 'needs', `${what}: the subagent going on is not an answer to it`);
      claude(h.hub, 'PostToolUse', { tool: 'Bash', t: Date.now() + 1 });
      assert.deepStrictEqual([h.hub.claudeWaits, h.hub.list()[0].state], [false, 'working'], what);
    }
  }
});

test('two open prompts of one session, answered in either order: over with the last', async (t) => {
  for (const order of [['00000000000000aa', '00000000000000bb'], ['00000000000000bb', '00000000000000aa']]) {
    t.mock.timers.reset();
    const h = peekHub(t);
    claude(h.hub, 'UserPromptSubmit');
    ask(h.hub, '00000000000000aa');
    claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: Date.now() + 1 });
    ask(h.hub, '00000000000000bb', { agentId: 'x1', agent: 'Explore' });
    h.hub.answer(order[0], 'allow');
    assert.strictEqual(h.hub.claudeWaits, true);
    h.hub.answer(order[1], 'allow');
    assert.strictEqual(h.hub.claudeWaits, false);
  }
});

test('a subagent\'s prompt noticed long after it asked is still that subagent\'s', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  const q = ask(h.hub, '00000000000000cc', { agentId: 'x1', agent: 'Explore' });
  await h.pass(12000);
  claude(h.hub, 'Notification', { ntype: 'permission_prompt' });
  q.close();
  assert.deepStrictEqual([h.hub.claudeWaits, h.hub.list()[0].state], [false, 'working']);
});

test('an answered peek that shows the next session\'s question is not taken down for a connection', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  claude(h.hub, 'UserPromptSubmit', { session: 's2', cwd: 'C:\\w\\web' });
  ask(h.hub);
  claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: Date.now() + 1 });
  await h.pass(500);
  h.hub.answer('0123456789abcdef', 'allow');
  ask(h.hub, '00000000000000dd', { session: 's2', cwd: 'C:\\w\\web' }); // the page shows it in this peek
  h.hub.onConnection(bt('Headphones'));
  await h.pass(4000);
  assert.deepStrictEqual(h.peeks, [['permission', 'api']]);
});

test('in-place news still asks for fullscreen and Do Not Disturb', async (t) => {
  for (const hold of [{ quns: 3 }, { dnd: 1 }]) {
    t.mock.timers.reset();
    const h = peekHub(t);
    h.hub.onConnection(bt('Headphones'));
    await h.pass(500);
    Object.assign(h.state, hold);
    for (let i = 0; i < 5; i++) { // drops and comes back every 2 s
      h.hub.onConnection(bt('Headphones', i % 2 === 1));
      await h.pass(2000);
    }
    assert.deepStrictEqual(h.peeks, [['connected', 'Headphones'], null], JSON.stringify(hold));
    Object.assign(h.state, { quns: 5, dnd: 0 });
    await h.pass(2250);
    assert.deepStrictEqual(h.peeks[2], ['disconnected', 'Headphones'], 'the latest, afterwards');
  }
});

test('a device that keeps coming and going does not hold up what waits behind it', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  await h.pass(12000);
  h.hub.onConnection(bt('Headphones'));
  await h.pass(500);
  claude(h.hub, 'Stop');
  for (let i = 0; i < 4; i++) {
    h.hub.onConnection(bt('Headphones', i % 2 === 1));
    await h.pass(1500);
  }
  assert.deepStrictEqual(h.peeks.slice(0, 3), [['connected', 'Headphones'], null, ['finished', 'api']]);
});

test('island open: a connection waits until the banner before it has had its time', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  await h.pass(12000);
  h.hub.setIslandOpen(true);
  claude(h.hub, 'Stop');
  await h.pass(500);
  h.hub.onConnection(wifi('Home_5G'));
  h.hub.onConnection(bt('Headphones'));
  await h.pass(3000);
  assert.deepStrictEqual(h.banners, [['finished', 'api']], 'Claude\'s banner keeps its 4 s');
  await h.pass(1000);
  assert.deepStrictEqual(h.banners.slice(1), [['connected', 'Home_5G']], 'one at a time');
  h.hub.onConnection(wifi('Home_5G', false)); // the same device: in place, at once
  await h.pass(250);
  assert.deepStrictEqual(h.banners.slice(2), [['disconnected', 'Home_5G']]);
  await h.pass(3000);
  assert.deepStrictEqual(h.banners.slice(3), [['connected', 'Headphones']]);
  assert.strictEqual(h.hub.queue.length, 0);
});

test('a connection waiting for a banner shows as a peek when the island closes first', async (t) => {
  const h = peekHub(t);
  claude(h.hub, 'UserPromptSubmit');
  await h.pass(12000);
  h.hub.setIslandOpen(true);
  claude(h.hub, 'Stop');
  await h.pass(500);
  h.hub.onConnection(wifi('Home_5G'));
  await h.pass(500);
  h.hub.setIslandOpen(false);
  await h.pass(1000);
  assert.deepStrictEqual(h.peeks, [['connected', 'Home_5G']]);
});

test('an answer keeps its moment also when Claude moves on at once and a connection waits', async (t) => {
  const h = peekHub(t);
  const at = [];
  h.hub.on('peek', () => at.push(Date.now()));
  claude(h.hub, 'UserPromptSubmit');
  ask(h.hub);
  claude(h.hub, 'Notification', { ntype: 'permission_prompt', t: Date.now() + 1 });
  await h.pass(500);
  h.hub.onConnection(bt('Headphones'));
  const answered = Date.now();
  h.hub.answer('0123456789abcdef', 'allow');
  claude(h.hub, 'PostToolUse', { tool: 'Bash', t: Date.now() + 2 });
  await h.pass(3000);
  assert.deepStrictEqual(h.peeks, [['permission', 'api'], null, ['connected', 'Headphones']]);
  assert.ok(at[2] - answered >= 1500, `${at[2] - answered} ms`); // the page shows "Allowed" for a second
});

// ---- island.log ---------------------------------------------------------------------------

test('the log says why a connection peek was held, dropped or shown, once each and never its name', async (t) => {
  const notes = [];
  const run = async (what, fn) => {
    t.mock.timers.reset();
    notes.length = 0;
    const h = peekHub(t);
    h.hub.note = (s) => notes.push(s);
    await fn(h);
    assert.ok(!/Home_5G|Headphones/.test(notes.join()), what);
    return [...notes];
  };
  assert.deepStrictEqual(await run('shown', async (h) => { h.hub.onConnection(wifi('Home_5G')); await h.pass(6000); }), ['connection wifi on: shown']);
  assert.deepStrictEqual(await run('dnd', async (h) => { h.state.dnd = 1; h.hub.onConnection(wifi('Home_5G', false)); await h.pass(12000); }),
    ['connection wifi off: held, Do Not Disturb', 'connection wifi off: dropped, too old (Do Not Disturb)']);
  assert.deepStrictEqual(await run('fullscreen', async (h) => { h.state.quns = 3; h.hub.onConnection(bt('Headphones')); await h.pass(3000); h.state.quns = 5; await h.pass(3000); }),
    ['connection bt on: held, fullscreen app or presentation (3)', 'connection bt on: shown']);
  assert.deepStrictEqual(await run('lock', async (h) => { h.hub.setLocked(true); h.hub.onConnection(bt('Headphones')); await h.pass(12000); }),
    ['connection bt on: held, PC locked or asleep', 'connection bt on: dropped, too old (PC locked or asleep)']);
  assert.deepStrictEqual(await run('Claude', async (h) => { ask(h.hub); h.hub.onConnection(bt('Headphones')); await h.pass(7000); }),
    ['connection bt on: held, Claude waits for you']);
  assert.deepStrictEqual(await run('Claude asks', async (h) => { h.hub.onConnection(bt('Headphones')); await h.pass(500); ask(h.hub); }),
    ['connection bt on: shown', 'connection bt on: removed, Claude waits for you']);
  assert.deepStrictEqual(await run('open', async (h) => { h.hub.setIslandOpen(true); h.hub.onConnection(wifi('Home_5G')); await h.pass(500); ask(h.hub); h.hub.onConnection(wifi('Home_5G', false)); await h.pass(500); }),
    ['connection wifi on: shown as a banner', 'connection wifi off: dropped, island open and Claude waits for you']);
  assert.deepStrictEqual(await run('newer', async (h) => { h.hub.onConnection(wifi('Home_5G', false)); await h.pass(500); h.hub.onConnection(wifi('Home_5G')); await h.pass(1000); }),
    ['connection wifi off: shown', 'connection wifi off: replaced, newer news', 'connection wifi on: shown']);
  assert.deepStrictEqual(await run('bad line', async (h) => { for (let i = 0; i < 3; i++) h.hub.onLine(dropletLine({ name: '' })); }),
    ['connection: a line from droplet was not valid (noted once)']);
});

test('names are never logged', async (t) => {
  const { hub, pass } = peekHub(t);
  const lines = [];
  hub.log = (...a) => lines.push(a.join(' '));
  hub.onConnection(wifi('Home_5G'));
  hub.onConnection(bt('Headphones'));
  await pass(8000);
  assert.ok(lines.length >= 3);
  assert.ok(!/Home_5G|Headphones/.test(lines.join()), lines.join());
});

test('its links: whole numbers, and what Windows is asked to open is fixed', () => {
  assert.strictEqual(droplet.settingsLink(100, -200), 'prahaar-droplet://settings?x=100&y=-200');
  assert.strictEqual(droplet.settingsLink(99.6, 0.4), 'prahaar-droplet://settings?x=100&y=0');
});

// ---- the pipe's two users ----------------------------------------------------------

let n = 0;
function makeHub() {
  const hub = new Hub({ ctl, pipe: `\\\\.\\pipe\\island-test-${process.pid}-${++n}` });
  hub.got = [];
  hub.onConnection = (c) => hub.got.push(c);
  return hub;
}
const claudeLine = (over = {}) => JSON.stringify({ v: 1, src: 'claude', event: 'UserPromptSubmit', session: 's1', cwd: 'C:\\work\\api', t: Date.now(), ...over });
const dropletLine = (over = {}) => JSON.stringify(msg({ t: Date.now(), ...over }));

test('neither on: no pipe', () => {
  const hub = makeHub();
  hub.setSources({ claude: false, droplet: false });
  assert.strictEqual(hub.running, false);
});

test('each source alone: only its own lines count', (t) => {
  const hub = makeHub();
  t.after(() => hub.stop());
  hub.setSources({ claude: false, droplet: true });
  assert.strictEqual(hub.running, true);
  hub.onLine(claudeLine());
  hub.onLine(claudeLine({ event: 'Usage', five: { p: 40, r: Date.now() / 1000 + 600 } }));
  hub.onLine(dropletLine());
  assert.deepStrictEqual([hub.list().length, hub.usage, hub.got.length], [0, null, 1]);
  hub.setSources({ claude: true, droplet: false });
  hub.onLine(claudeLine());
  hub.onLine(dropletLine());
  assert.deepStrictEqual([hub.list().length, hub.got.length], [1, 1]);
});

test('Claude Code off while droplet keeps the pipe: sessions, usage and questions go, the pipe stays', (t) => {
  const hub = makeHub();
  t.after(() => hub.stop());
  hub.setSources({ claude: true, droplet: true });
  const server = hub.server;
  hub.onLine(claudeLine({ event: 'Usage', five: { p: 40, r: Date.now() / 1000 + 600 } }));
  let closed = false;
  const sock = { once() {}, destroy() { closed = true; } };
  assert.strictEqual(hub.onLine(claudeLine({ event: 'PermissionRequest', tool: 'Bash', ask: '0123456789abcdef', act: 'ls' }), sock), true);
  hub.setSources({ claude: false, droplet: true });
  assert.deepStrictEqual([hub.list().length, hub.usage, hub.questions.size, closed], [0, null, 0, true]);
  assert.strictEqual(hub.server, server, 'the same pipe, never closed in between');
});

test('a droplet flood is cut off and leaves Claude Code\'s limit alone', (t) => {
  const hub = makeHub();
  t.after(() => hub.stop());
  hub.setSources({ claude: true, droplet: true });
  for (let i = 0; i < 1000; i++) hub.onLine(dropletLine());
  assert.strictEqual(hub.got.length, 20);
  hub.onLine(claudeLine());
  assert.strictEqual(hub.list().length, 1);
});

test('over a real pipe with Claude Code off: droplet is heard, an ask is hung up on at once', async (t) => {
  const hub = makeHub();
  t.after(() => hub.stop());
  hub.setSources({ claude: false, droplet: true });
  const say = (line) => new Promise((resolve, reject) => {
    const s = net.connect(hub.pipe, () => s.write(line + '\n'));
    s.on('error', reject);
    s.on('close', () => resolve('closed'));
    if (line.includes('droplet')) setTimeout(() => s.end(), 100);
    else setTimeout(() => resolve('still open'), 1500).unref();
  });
  await say(dropletLine({ kind: 'bt', name: 'Kopfhörer' }));
  assert.deepStrictEqual(hub.got, [{ kind: 'bt', name: 'Kopfhörer', connected: true }]);
  assert.strictEqual(await say(claudeLine({ event: 'PermissionRequest', ask: '0123456789abcdef' })), 'closed');
});
