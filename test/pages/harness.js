// Runs one scene on the real island.html or settings.html in an offscreen window
// (nothing on screen, no sound, no real input) and writes what it saw as JSON:
//
//   electron test/pages/harness.js <scene> <out.json> <scratch profile folder>
//
// Started by test/pages.test.js. One page load per process: a second one fails.
// PAGES_SHOTS=<folder> also saves the scene's pictures there; PAGES_ROOT=<folder>
// takes the pages from another checkout.

const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const [scene, out, profile] = process.argv.slice(-3);
const ROOT = process.env.PAGES_ROOT || path.join(__dirname, '..', '..');
app.setPath('userData', profile);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LONG = 'Living room speaker with a very long name (left side)';

// One permission question and its session, as the hub sends them.
const question = (over = {}) => ({
  id: 'q1', session: 's1', label: 'api', agentId: '', agent: '', tool: 'Bash', act: 'npm test', cut: false, desc: '', always: '', at: Date.now(), ...over,
});
const activity = (questions) => ({ connected: 'on', sessions: [], questions, usage: null, usagePos: 'bottom' });
const connection = (key, connected, label = 'Headphones', icon = 'bt') => ({
  key, session: `conn:${key}`, kind: connected ? 'connected' : 'disconnected', icon, label, tool: '', durationMs: 0, agents: 0, chime: false,
});
const needs = (key, over = {}) => ({ key, session: 's1', kind: 'permission', label: 'api', tool: 'Bash', durationMs: 0, agents: 0, chime: false, ...over });

// The pill as drawn. cut: the text is wider than its box, so it ends in "…".
const PILL = `(() => {
  const cut = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().width > e.getBoundingClientRect().width + 0.01; };
  const pill = document.getElementById('pill'), at = (id) => document.getElementById(id);
  return {
    label: at('pillLabel').textContent, labelWidth: at('pillLabel').getBoundingClientRect().width,
    status: at('pillStatus').textContent, statusCut: cut(at('pillStatus')),
    dot: getComputedStyle(pill.querySelector('.link-dot')).display !== 'none', off: pill.classList.contains('off'),
    icon: (/class="ic ([\\w-]+)"/.exec(at('pillIcon').innerHTML) || [])[1],
    ask: document.body.classList.contains('ask'), overflow: pill.scrollWidth > pill.clientWidth,
  };
})()`;
const BANNER = `(() => {
  const b = document.getElementById('banner'), s = b.lastElementChild;
  const r = document.createRange(); r.selectNodeContents(s);
  return { status: s.textContent, statusCut: r.getBoundingClientRect().width > s.getBoundingClientRect().width + 0.01, width: b.getBoundingClientRect().width };
})()`;
const click = (label) => `[...document.querySelectorAll('#askbox .ask-btns button')].find((b) => b.textContent === '${label}').click(); 1`;

async function answerAfterConnection({ js, send, shot }, answer) {
  send('peek', connection(1, false));
  await sleep(400);
  const before = await js(PILL);
  send('peek', null);
  await sleep(100);
  send('activity', activity([question()]));
  send('peek', needs(2));
  await sleep(700); // Allow counts from 500 ms on
  await js(click(answer));
  await sleep(250);
  await shot(`answer-${scene}`);
  return { connection: before, result: await js(PILL) };
}

const SCENES = {
  // A connection peek, then Claude's question answered on the island.
  allowed: (w) => answerAfterConnection(w, 'Allow'),
  denied: (w) => answerAfterConnection(w, 'Deny'),
  tooLate: (w) => answerAfterConnection(w, 'Allow'), // answered in the terminal a moment before

  // Answered here while an older prompt of the session still waits in the terminal.
  async olderPromptStays({ js, send }) {
    send('activity', activity([question({ agentId: 'x1', agent: 'Explore', tool: 'Read' })]));
    send('peek', needs(1, { tool: 'Read' }));
    await sleep(700);
    await js(click('Allow'));
    send('activity', activity([]));
    send('peek', needs(1, { still: true }));
    await sleep(300);
    const result = await js(PILL);
    await sleep(1200);
    return { result, after: await js(PILL) };
  },

  // The colors the dot was seen in, frame by frame: a new peek after another one's,
  // then news about the same device in place.
  async dotColors({ js, send }) {
    const seen = async (p) => {
      await js(`window.seen = []; window.watch = true; (function f() {
        const dot = document.querySelector('#pill .link-dot'), c = getComputedStyle(dot).color;
        if (document.getElementById('pillStatus').textContent === '${p.kind === 'connected' ? 'Connected' : 'Disconnected'}' && window.seen.at(-1) !== c) window.seen.push(c);
        if (window.watch) requestAnimationFrame(f);
      })(); 1`);
      send('peek', p);
      await sleep(500);
      return js('window.watch = false; window.seen');
    };
    const first = await seen(connection(1, false));
    send('peek', null);
    await sleep(500);
    const next = await seen(connection(2, true));
    return { first, next, inPlace: await seen(connection(3, false)) };
  },

  async longNames({ js, send, shot }) {
    const peeks = [], banners = [];
    let key = 0;
    for (const [label, icon] of [[LONG, 'bt'], ['W'.repeat(60), 'wifi'], ['Home_5G', 'wifi']]) {
      for (const connected of [true, false]) {
        send('peek', connection(++key, connected, label, icon));
        await sleep(350);
        peeks.push(await js(PILL));
        await shot(`peek-${key}`);
        send('peek', null);
        await sleep(50);
        send('banner', connection(key, connected, label, icon));
        await sleep(50);
        banners.push(await js(BANNER));
      }
    }
    // A status that holds a tool's name may still be cut: the project comes first.
    send('peek', needs(++key, { label: 'a-project-with-a-long-name', tool: 'mcp__server__a_tool_with_quite_a_long_name_of_its_own' }));
    await sleep(350);
    return { peeks, banners, tool: await js(PILL) };
  },
};

// The settings as main sends them (settingsPayload). Heights as the page reports
// them, for a flyout 360 wide.
async function settings() {
  const payload = (over = {}, claude = 'off') => ({
    values: {
      glass: true, transparency: 35, songColor: 22, openDelay: 150, closeDelay: 120, claudeSound: true, autoUpdate: true,
      privacyDot: true, privacyClosed: false, claudeUsagePos: 'bottom', connectionPeeks: true,
    },
    store: false, startWithWindows: true, trayShown: true, windowsTransparency: true, forceSolid: false, pinned: false,
    accent: '#0078d4', shelfCount: 0, version: '1.1.0', claude: { status: claude, available: true, aliasOff: false, installed: true, error: '' },
    update: { status: 'idle', enabled: true }, tab: 'island', droplet: { installed: false, starting: false }, ...over,
  });
  let height = 0;
  const actions = [];
  ipcMain.handle('settings-get', () => payload());
  ipcMain.on('settings-size', (_e, h) => { height = h; });
  ipcMain.on('settings-action', (_e, a) => actions.push(a));
  const { js, send, shot } = await open('settings.html', 'settings-preload.js', 360, 792);
  send('settings-shown');
  const seen = {};
  for (const [name, p] of Object.entries({
    without: payload(),
    withoutClaude: payload({}, 'on'),
    installed: payload({ droplet: { installed: true, starting: false } }),
    installedClaude: payload({ droplet: { installed: true, starting: false } }, 'on'),
    off: payload({ tab: 'droplet', droplet: { installed: true, starting: false } }),
    starting: payload({ tab: 'droplet', droplet: { installed: true, starting: true } }),
    removed: payload({ tab: 'droplet' }), // uninstalled while its tab was open
  })) {
    send('settings', p);
    await sleep(300);
    seen[name] = await js(`(() => {
      const shown = (id) => { const e = document.getElementById(id); return !!e && e.getClientRects().length > 0; };
      const s = document.getElementById('scroll');
      return { tabs: shown('tabs'), island: shown('pageIsland'), droplet: shown('pageDroplet'), peeks: shown('connectionCard'), on: shown('droplet'),
        scrolls: s.scrollHeight > s.clientHeight, install: document.body.innerText.includes('Install') };
    })()`);
    seen[name].height = height;
    await shot(`settings-${name}`);
  }
  await js("(document.getElementById('droplet') || { click() {} }).click(); 1");
  await sleep(100);
  return { ...seen, actions };
}

async function island() {
  ipcMain.handle('snapshot', async () => ({
    config: { glass: false, dark: true, transparency: 35, songColor: 0 }, media: null, art: null, shelf: [], activity: activity([]),
  }));
  ipcMain.handle('activity-answer', () => scene !== 'tooLate');
  return SCENES[scene](await open('island.html', 'preload.js', 476, 264));
}

async function open(page, preload, width, height, zoom = 1.25) {
  const w = new BrowserWindow({
    width: Math.round(width * zoom), height: Math.round(height * zoom), show: false, frame: false, enableLargerThanScreen: true,
    webPreferences: { offscreen: true, preload: path.join(ROOT, preload) },
  });
  await w.loadFile(path.join(ROOT, page));
  w.webContents.setAudioMuted(true);
  w.webContents.setZoomFactor(zoom); // a screen at 125 %
  await sleep(300);
  return {
    js: (s) => w.webContents.executeJavaScript(s),
    send: (c, v) => w.webContents.send(c, v),
    shot: async (name) => {
      if (process.env.PAGES_SHOTS) fs.writeFileSync(path.join(process.env.PAGES_SHOTS, `${name}.png`), (await w.webContents.capturePage()).toPNG());
    },
  };
}

app.whenReady().then(() => (scene === 'settings' ? settings() : island())).then((r) => {
  fs.writeFileSync(out, JSON.stringify(r));
  app.exit(0);
}, (e) => { console.error(e); app.exit(1); });
setTimeout(() => app.exit(2), 30000);
