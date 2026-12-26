// island: hover-reveal top island for Windows.
// Run:     bun install && bun run start
// Flags:   --open   start with the island pinned open (for testing)
//          --solid  start with glass off
// Env:     ISLAND_DEBUG=1 log open/close; ISLAND_SHOT=file.png save a capture of the page once open
// Hotkeys: Ctrl+Alt+I pin/unpin the island, Ctrl+Alt+Q quit,
//          Ctrl+Alt+J go to the Claude Code session that needs you,
//          Ctrl+Alt+D mark a glitch in island.log (with the last swipes).

const {
  app, BrowserWindow, screen, globalShortcut, ipcMain, Tray, Menu,
  desktopCapturer, nativeTheme, systemPreferences, nativeImage, shell, powerMonitor, net,
} = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { MediaHelper } = require('./media/helper');
const { ArtistIndex, ArtistResolver, isSpotify, artistTarget, firstArtist } = require('./media/artists');
const { SpotifyCli } = require('./media/spotify-cli');
const { SpotifyExtras } = require('./media/spotify-extras');
const { Settings } = require('./settings');
const { Shelf } = require('./shelf');
const { trayImage } = require('./icon');
const { isPromoted, setPromoted } = require('./tray-visibility');
const { Hub } = require('./activity/hub');
const { Ctl } = require('./activity/helper');
const claudeHooks = require('./activity/claude-hooks');
const droplet = require('./activity/droplet');
const { DropletTab } = require('./droplet-tab');
const { Updater } = require('./updater');
const { DiagLog } = require('./diag-log');
const edition = require('./edition');
const link = require('./link');

// Started by a link (link.js)? Websites can do that too, so nothing else on that
// command line counts: no --quit, no --start-with-windows.
const startLink = link.fromArgs(process.argv);
const ARGS = startLink ? [] : process.argv.slice(1);

// Expanded island shape, in DIP. Must match --w / --h / --shelf-h in island.html.
const SHAPE_W = 380;
const SHAPE_H = 140;        // music only
const SHELF_H = 76;         // extra height when the file shelf shows
// Window is bigger than the shape so the spring overshoot, the top "ears"
// and the shadow are not clipped. Sized for the tallest island once, since
// the window is never resized or moved (see closeIsland).
const PAD_X = 48;
const PAD_B = 48;
const WIN_W = SHAPE_W + PAD_X * 2;
const WIN_H = SHAPE_H + SHELF_H + PAD_B;
let shapeH = SHAPE_H;       // current island height, reported by the renderer

// Live-activity peek pill. Must match --pw / --ph in island.html.
const PEEK_W = 300;
const PEEK_H = 40;
const ASK_W = 360;   // must match --aw / --ah in island.html
const ASK_H = 118;

const HOT_W = 240;          // hot zone width, centered on the top edge
const HOT_H = 3;            // px from the top edge that triggers
const LEAVE_PAD = 10;       // tolerance around the shape before leaving counts
const TICK_MS = 16;
// Open delay (dwell on the hot zone) and close delay come from settings.

// Settings flyout: as wide as Windows' Quick Settings, and placed like it.
const SETTINGS_W = 360;
const SETTINGS_MARGIN = 12;     // gap to the screen edge and the taskbar
const SETTINGS_FADE_OUT_MS = 120;

let win = null;
let settingsWin = null;
let settingsHiddenAt = 0;
let settingsShownAt = 0;
let settingsH = 600;            // content height the flyout page asked for
let settingsHideTimer = null;
let settingsAt = null;          // { x, y } a link asked for, until the flyout hides
let tray = null;
let ready = false;
let isOpen = false;
let pinned = false;
let previewing = false;     // island held open while the settings flyout is in use
let leaveSince = 0;
let hotSince = 0;
let current = null; // display the island is on

const settings = new Settings(app.getPath('userData'));
// Glass = blurred capture of the screen behind the island. It needs the
// window excluded from capture, which also hides it from screenshots.
let forceSolid = ARGS.includes('--solid');
let theme = { dark: true, transparency: true };
const sourceIds = new Map(); // display id -> desktopCapturer source id

// Packaged: smtc.exe ships in resources. Development: compiled on first run.
const media = new MediaHelper({ exe: app.isPackaged ? path.join(process.resourcesPath, 'smtc.exe') : null });
// Artist name -> Spotify ID list (scripts/build-artists.js); ISLAND_ARTISTS points at another file.
// Without it, artist names still open Spotify's search.
const artistIndex = new ArtistIndex(process.env.ISLAND_ARTISTS
  || (app.isPackaged ? path.join(process.resourcesPath, 'artists.tsv') : path.join(__dirname, 'media', 'artists.tsv')));
const artists = new ArtistResolver(artistIndex);
let artistsChecked = false;
// Next songs, like and song facts from Spotify's own command-line tool, while the island is open.
const extras = new SpotifyExtras({ cli: new SpotifyCli(), artist: (text) => firstArtist(text, artistIndex) });
const shelf = new Shelf(app.getPath('userData'));

// Chromium marks a window's page hidden while other windows cover it, and
// then draws no frames: an open waited seconds for its first frame (island.log
// showed 3 s after a lock; 5-7 s with a topmost window over the island), the
// island "slow to drop down" that Yatin saw. island's own window must always
// draw when asked, and it only asks while open or moving, so it never needs
// the saving. (This also keeps Chromium from hiding the input child window,
// the old dead-clicks cause; backgroundThrottling stays on as well.)
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const DEBUG = process.env.ISLAND_DEBUG === '1';
const log = (...a) => { if (DEBUG) console.log('[island]', ...a); };

// island.log: timings around sleep, lock and slow opens (diag-log.js).
const diag = new DiagLog(app.getPath('userData'));
let wokeAt = 0;             // last resume, unlock or main-process stall: opens soon after are logged
let lastTickAt = 0;
let openAskedAt = 0;        // when main sent the last open
const wake = (what) => { wokeAt = Date.now(); diag.write(what); };

// The Microsoft Store package (edition.js): no updater, no registry writes.
const STORE = edition.isStore();

// Live activities: Claude Code sessions reported by islandctl.exe hooks.
// Packaged: islandctl.exe ships in resources. Development: compiled on first run.
const ctl = new Ctl({ exe: app.isPackaged ? path.join(process.resourcesPath, 'islandctl.exe') : null });
let hookExe = null;         // islandctl.exe as Claude Code's hooks run it, once located
// Store build: the user can turn the alias off in Windows; hooks can't run without it.
const aliasOff = () => STORE && !!hookExe && !edition.aliasReady(hookExe);
let claudeError = '';       // last connect/disconnect failure, shown in settings
// Whether island's hooks are in Claude Code's settings: 'on', 'other' (another
// copy of island), 'partial' or 'off'. Claude Code is "on" in island when they
// are there at all; off, nothing of it runs or shows (people without Claude Code).
let claudeStatus = 'off';
const hub = new Hub({ ctl, log, note: (text) => diag.write(text), sound: () => settings.values.claudeSound });
let peek = null;            // the peek showing, from hub
let peekDisplay = null;

// Updates from GitHub Releases (updater.js). Only the installed app updates
// itself; a development copy only with ISLAND_UPDATE_URL (a local test server),
// and the Store package never: the Store updates it.
const UPDATES = !STORE && (app.isPackaged || !!process.env.ISLAND_UPDATE_URL);
const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;
const UPDATE_IDLE_S = 10 * 60;   // installs on its own after this long without input
const updater = new Updater({
  version: app.getVersion(),
  dir: path.join(app.getPath('temp'), 'island-update'),
  fetch: (url, opts) => net.fetch(url, opts),
  log,
  apiUrl: process.env.ISLAND_UPDATE_URL,
});

if (!app.requestSingleInstanceLock() || ARGS.includes('--quit') || (startLink && !startLink.ok)) {
  // Either another copy is running (it gets our argv), or we were only
  // asked to quit and nothing was running, or started by a link that is not one.
  app.quit();
}
// `electron . --quit` closes the running copy cleanly; launching again
// without it opens the settings flyout. A copy started at sign-in (`--login`)
// changes nothing: with two login items, the second one used to open the
// flyout at every sign-in. Neither does the other build (GitHub or Store), or
// a dev copy next to the installed one: the Store build's startup task can't
// pass --login. A link comes first and alone, whichever build Windows started for it.
app.on('second-instance', (_e, argv) => {
  const l = link.fromArgs(argv);
  if (l) {
    if (l.ok && settingsWin) showSettings(l.at);
    else log('link ignored');
  } else if (argv.includes('--quit')) app.quit();
  else if (argv.includes('--login')) log('second copy started at sign-in: ignored');
  else if (!edition.sameProgram(argv[0], process.execPath)) {
    log('another island started:', argv[0]);
    diag.write('another island started: ignored');
  } else if (settingsWin) showSettings();
});

function displayAt(p) {
  return screen.getDisplayNearestPoint(p);
}

function windowBounds(d) {
  const b = d.bounds;
  return {
    x: Math.round(b.x + (b.width - WIN_W) / 2),
    y: b.y,
    width: WIN_W,
    height: WIN_H,
  };
}

function shapeRect(d) {
  const b = d.bounds;
  return {
    x: b.x + (b.width - SHAPE_W) / 2,
    y: b.y,
    width: SHAPE_W,
    height: shapeH,
  };
}

// ---- theme and glass ------------------------------------------------------

// Follow the taskbar's theme and the "Transparency effects" switch.
function readTheme() {
  return new Promise((resolve) => {
    execFile('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'],
      { windowsHide: true }, (_err, out) => {
        const dword = (name, fallback) => {
          const m = new RegExp(`${name}\\s+REG_DWORD\\s+0x([0-9a-f]+)`, 'i').exec(out || '');
          return m ? parseInt(m[1], 16) : fallback;
        };
        resolve({
          dark: dword('SystemUsesLightTheme', 0) === 0,
          transparency: dword('EnableTransparency', 1) === 1,
        });
      });
  });
}

function config() {
  const s = settings.values;
  return {
    glass: s.glass && !forceSolid && theme.transparency,
    dark: theme.dark,
    transparency: s.transparency,
    songColor: s.songColor,
  };
}

function applyConfig() {
  if (!win || win.isDestroyed()) return;
  send('config', config());
  if (isOpen && config().glass) sendCapture(current); // switched to glass while open
  sendSettings();
}

async function refreshTheme() {
  const next = await readTheme();
  if (next.dark !== theme.dark || next.transparency !== theme.transparency) {
    const iconChanged = next.dark !== theme.dark;
    theme = next;
    if (iconChanged && tray) tray.setImage(trayImage(theme.dark));
    applyConfig();
  }
}

async function captureSource(d) {
  if (sourceIds.has(d.id)) return sourceIds.get(d.id);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  sourceIds.clear();
  for (const s of sources) sourceIds.set(Number(s.display_id), s.id);
  return sourceIds.get(d.id) || (sources[0] && sources[0].id) || null;
}

// Store build: Windows' answer to the borderless capture request (started at
// launch). The first capture waits for it, at most 3 s: a capture started before
// the consent keeps its border until it stops. null once answered.
let borderless = null;

async function sendCapture(d) {
  if (!config().glass) return;
  if (borderless) await Promise.race([borderless, new Promise((r) => setTimeout(r, 3000))]);
  try {
    const sourceId = await captureSource(d);
    if (sourceId) send('capture', { sourceId, display: d.bounds, window: windowBounds(d) });
  } catch (e) {
    log('capture source failed', e.message);
  }
}

// ---- window ----------------------------------------------------------------

function createWindow() {
  win = new BrowserWindow({
    ...windowBounds(screen.getPrimaryDisplay()),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,     // never steals focus from the app you are typing in
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      // Must stay on (the default). With it off, Electron never tells Chromium
      // the page was hidden, so when Windows hides the window (display off in
      // standby, lock screen, covered, hide()) Chromium hides its input child
      // window (Chrome_RenderWidgetHostHWND) and never shows it again. Clicks
      // then hit the top-level window, which eats the button-down
      // (MA_NOACTIVATEANDEAT, the window can't activate): dead clicks after sleep.
      backgroundThrottling: true,
    },
  });
  // Electron creates this frameless transparent window ~5 DIP too wide
  // (481 for 476), which put the island 3 physical px right of center.
  // Setting the bounds again gives the requested size.
  win.setBounds(windowBounds(screen.getPrimaryDisplay()));
  win.setAlwaysOnTop(true, 'screen-saver');
  // Never in screen shares, screenshots or recordings. Glass needs it (it would
  // blur its own picture); solid has it too, so a shared screen never shows song
  // titles, project names or Claude Code's questions.
  win.setContentProtection(true);
  // Transparent parts never block clicks. The renderer turns mouse input back
  // on while the cursor is over the shape itself.
  win.setIgnoreMouseEvents(true);
  win.loadFile('island.html');
  let loads = 0;
  win.webContents.on('did-finish-load', () => {
    ready = true;
    if (process.env.ISLAND_CSS) win.webContents.insertCSS(process.env.ISLAND_CSS); // dev: style overrides for screenshots
    if (loads++) {
      // Reloaded after a crash: the page starts closed; bring it back to where main is.
      if (isOpen) {
        openAskedAt = Date.now(); // island.log times this open from now, not from the first one
        send('open-page', 0);
        send('island-state', 'open');
        sendCapture(current);
      } else if (peek) {
        showPeek(peek);
      }
    } else if (ARGS.includes('--open')) {
      pinned = true;
      openIsland(screen.getPrimaryDisplay());
    }
    // smtc.exe reports camera/mic use once at start: if that came before the page
    // was ready, the closed notch still needs the window shown.
    sendPrivacy();
  });
  // A crashed island page would stay dead (and invisible) until a restart.
  win.webContents.on('render-process-gone', (_e, details) => {
    log('island page gone:', details.reason);
    diag.write('island page gone:', details.reason, details.exitCode);
    ready = false;
    if (details.reason !== 'clean-exit') setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 1000);
  });
}

function send(channel, value) {
  if (ready && win && !win.isDestroyed()) win.webContents.send(channel, value);
}

// page: 0 music, 2 activity (opened while a peek shows)
function openIsland(d, page = 0) {
  if (isOpen || !ready) return;
  isOpen = true;
  leaveSince = 0;
  current = d;
  // Only move when the display changed: see closeIsland for why the window
  // otherwise stays put.
  const b = windowBounds(d);
  const now = win.getBounds();
  if (b.x !== now.x || b.y !== now.y) win.setBounds(b);
  win.setAlwaysOnTop(true, 'screen-saver'); // re-assert: other topmost windows may sit above us
  sendCapture(d);
  if (!win.isVisible()) win.showInactive(); // first open only
  send('open-page', page);
  openAskedAt = Date.now();
  send('island-state', 'open');
  extras.update({ open: true, media: media.state });
  hub.setIslandOpen(true); // a showing peek gives way; news comes as banners while open
  refreshTheme();
  refreshClaude();
  shelf.prune(); // files moved elsewhere since last time drop off
  if (process.env.ISLAND_SHOT) {
    setTimeout(async () => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.ISLAND_SHOT, img.toPNG());
      log('saved', process.env.ISLAND_SHOT);
    }, 1800);
  }
}

function closeIsland() {
  if (!isOpen) return;
  isOpen = false;
  pinned = false;
  previewing = false;
  held = false;
  send('island-state', 'closed');
  // The window stays where it is, fully transparent and click-through.
  // Hiding it, or moving it off-screen, after a click made Electron stop
  // delivering clicks to it on later opens: the controls went dead.
  setMouse(false);
  extras.update({ open: false, media: media.state });
  hub.setIslandOpen(false); // a needs-you still waiting peeks again
}

// ---- live-activity peeks ------------------------------------------------------

// A permission peek carrying a question (with Allow / Deny) is bigger than the pill.
function peekSize() {
  return peek && peek.kind === 'permission' && hub.questions.size ? [ASK_W, ASK_H] : [PEEK_W, PEEK_H];
}

function peekRect(d) {
  const b = d.bounds;
  const [w, h] = peekSize();
  return { x: b.x + (b.width - w) / 2, y: b.y, width: w, height: h };
}

function overPeek(p) {
  if (!peek || !peekDisplay || isOpen) return false;
  const r = peekRect(peekDisplay);
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

// Peeks show on the primary display. Like an open, the window only moves
// when the display changed.
function showPeek(p) {
  peek = p;
  if (p && ready && !isOpen) {
    const d = screen.getPrimaryDisplay();
    peekDisplay = d;
    current = d;
    const b = windowBounds(d);
    const now = win.getBounds();
    if (b.x !== now.x || b.y !== now.y) win.setBounds(b);
    win.setAlwaysOnTop(true, 'screen-saver');
    sendCapture(d);
    if (!win.isVisible()) win.showInactive();
  }
  if (!p) hub.setHover(false);
  send('peek', p);
}

function activityPayload() {
  return {
    connected: claudeStatus, sessions: hub.list(),
    // Permission prompts waiting for an answer from the island, oldest first,
    // and plan usage from Claude Code's status line (shown at the page's bottom or in its header).
    questions: hub.questionList(), usage: hub.usageInfo(), usagePos: settings.values.claudeUsagePos,
  };
}

function sendActivity() {
  send('activity', activityPayload());
}

// Re-read on start, after connect/disconnect and each time the island or the
// flyout opens (the user may edit Claude Code's settings by hand). Starts or
// stops Ctrl+Alt+J, and the pipe Claude Code's hooks talk to (refreshPipe).
let jumpKey = null;         // null, 'ours', or 'taken' (another app has it; not retried)
function refreshClaude() {
  const was = claudeStatus;
  claudeStatus = claudeHooks.status(hookExe);
  // Connected by an older island: add the hooks added since (SubagentStart).
  if (hookExe && claudeStatus === 'partial') {
    try {
      if (claudeHooks.upgrade(hookExe)) {
        claudeStatus = claudeHooks.status(hookExe);
        log('claude hooks upgraded:', claudeStatus);
        diag.write('claude hooks upgraded:', claudeStatus);
      }
    } catch (e) {
      diag.write('claude hooks upgrade failed:', e.message);
    }
  }
  const on = claudeStatus !== 'off';
  refreshPipe();
  if (on && !jumpKey) {
    // the Claude session that needs you
    jumpKey = registerShortcut('Control+Alt+J', () => hub.jumpLatest()) ? 'ours' : 'taken';
  } else if (!on && jumpKey) {
    if (jumpKey === 'ours') globalShortcut.unregister('Control+Alt+J');
    jumpKey = null;
  }
  if (claudeStatus !== was) {
    log('claude code', claudeStatus);
    sendActivity();
    sendSettings();
  }
}

// The pipe is open while Claude Code is on, or while droplet is installed and its
// Wi-Fi and Bluetooth peeks are on. Without either there is no pipe. Asks for
// droplet each time (with refreshClaude): it can be installed or removed while
// island runs.
let dropletInstalled = false;
function refreshPipe() {
  const was = dropletInstalled;
  dropletInstalled = droplet.installed(app);
  if (dropletInstalled !== was) {
    log('droplet', dropletInstalled ? 'installed' : 'not installed');
    sendSettings(); // the peeks' switch comes and goes with it
  }
  hub.setSources({ claude: claudeStatus !== 'off', droplet: dropletInstalled && settings.values.connectionPeeks });
}

function inHotZone(p, d) {
  const b = d.bounds;
  const cx = b.x + b.width / 2;
  return p.y >= b.y && p.y < b.y + HOT_H && Math.abs(p.x - cx) <= HOT_W / 2;
}

function inShape(p, d) {
  const r = shapeRect(d);
  return p.x >= r.x - LEAVE_PAD && p.x <= r.x + r.width + LEAVE_PAD
      && p.y >= r.y && p.y <= r.y + r.height + LEAVE_PAD;
}

// The window is click-through except while the cursor is over the island.
// Decided here from the polled cursor: Electron's { forward: true } mouse
// forwarding never reached the page on Windows, so clicks fell through.
let mouseOn = false;
function setMouse(on) {
  if (on === mouseOn || !win || win.isDestroyed()) return;
  mouseOn = on;
  log('mouse', on ? 'on' : 'off');
  if (on) win.setIgnoreMouseEvents(false);
  else win.setIgnoreMouseEvents(true);
}

function overShape(p, d) {
  const r = shapeRect(d);
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

// True while the progress bar is being dragged: keep the island open and
// taking the mouse even if the drag wanders outside it.
let held = false;

function tick() {
  // Ticks come every 16 ms; a long gap means the main process was stopped
  // (standby) or blocked, and the island could not open meanwhile.
  const now = Date.now();
  if (lastTickAt && now - lastTickAt > 1000) wake(`main tick gap ${now - lastTickAt} ms`);
  lastTickAt = now;
  const p = screen.getCursorScreenPoint();
  // A peek pill takes the mouse while the cursor is on it (click, x), and
  // its timer waits meanwhile.
  const onPeek = overPeek(p);
  setMouse((isOpen && (held || overShape(p, current))) || onPeek);
  hub.setHover(onPeek);
  if (!isOpen) {
    const d = displayAt(p);
    if (!inHotZone(p, d)) {
      hotSince = 0;
    } else if (!hotSince) {
      hotSince = Date.now();
    } else if (Date.now() - hotSince >= settings.values.openDelay) {
      hotSince = 0;
      log('open: cursor', p, 'display', d.bounds, 'scale', d.scaleFactor);
      openIsland(d, hub.openPage);
    }
    return;
  }
  if (pinned) return;
  if (held || inShape(p, current)) {
    leaveSince = 0;
  } else if (!leaveSince) {
    leaveSince = Date.now();
  } else if (Date.now() - leaveSince > settings.values.closeDelay) {
    log('close: cursor', p, 'shape', shapeRect(current));
    closeIsland();
  }
}

function togglePinned() {
  if (isOpen) {
    closeIsland();
  } else {
    pinned = true;
    openIsland(displayAt(screen.getCursorScreenPoint()));
  }
}

// ---- settings flyout --------------------------------------------------------

// Started by Windows at sign-in: `--login`, so a second copy started the same
// way (the installed app and a dev copy both set to start with Windows) quits
// quietly instead of opening the settings flyout in the first one.
function loginItem(login = true) {
  // In development the app runs as electron.exe <project dir>.
  const args = app.isPackaged ? [] : [app.getAppPath()];
  return { path: process.execPath, args: login ? [...args, '--login'] : args };
}

// Before 0.4.1 the login item had no `--login`. Electron only reports a login
// item as on when the registry value matches path and args exactly, so an old
// one read as off: rewrite it in the new form.
function upgradeLoginItem() {
  if (STORE) return; // a startup task in its manifest, switched in Windows' settings
  if (app.getLoginItemSettings(loginItem()).openAtLogin) return;
  if (!app.getLoginItemSettings(loginItem(false)).openAtLogin) return;
  app.setLoginItemSettings({ ...loginItem(), openAtLogin: true });
  log('login item: added --login');
}

function settingsPayload() {
  let accent = '#0078d4';
  try { accent = '#' + systemPreferences.getAccentColor().slice(0, 6); } catch {}
  return {
    values: settings.values,
    store: STORE,
    startWithWindows: !STORE && app.getLoginItemSettings(loginItem()).openAtLogin,
    trayShown,
    windowsTransparency: theme.transparency,
    forceSolid,
    pinned: isOpen && pinned && !previewing,
    accent,
    shelfCount: shelf.items.length,
    version: app.getVersion(),
    claude: {
      status: claudeStatus,
      available: !!hookExe,
      aliasOff: aliasOff(),
      installed: claudeHooks.installed(),
      error: claudeError,
    },
    update: { ...updater.state, enabled: UPDATES },
    tab: dropletTab.tab,
    droplet: { installed: dropletInstalled, starting: dropletTab.starting },
  };
}

// ---- the Control Center tab (droplet) ------------------------------------------

const dropletTab = new DropletTab({
  installed: () => { refreshPipe(); return dropletInstalled; }, // installed or removed since the flyout opened?
  running: () => ctl.running(droplet.EXE),
  open: openDropletSettings,
  changed: () => sendSettings(),
  hide: () => hideSettings(),
});

async function openDropletSettings() {
  const { x, y } = settingsWin.getContentBounds();
  try {
    await shell.openExternal(droplet.settingsLink(x, y));
    return true;
  } catch (e) {
    log('droplet link failed:', e.message);
    return false;
  }
}

// ---- updates ---------------------------------------------------------------

function autoCheck() {
  if (UPDATES && settings.values.autoUpdate) updater.check();
}

// Restart now (Settings, tray) or, with automatic updates on, once the PC has
// been idle a while and the island is not in use.
let installing = false;
async function installUpdate() {
  if (installing) return; // Restart clicked twice, or the idle install meanwhile
  installing = true;
  try {
    if (await updater.install({ relaunch: true })) app.quit();
  } finally {
    installing = false;
  }
}

function installWhenIdle() {
  if (!settings.values.autoUpdate || updater.state.status !== 'ready') return;
  if (isOpen || peek || (settingsWin && !settingsWin.isDestroyed() && settingsWin.isVisible())) return;
  if (powerMonitor.getSystemIdleTime() < UPDATE_IDLE_S) return;
  installUpdate();
}

let updateStatus = '';
updater.on('state', (s) => {
  if (s.status !== updateStatus) log('update', s.status, s.version || '', s.error || '');
  updateStatus = s.status;
  sendSettings();
});

function sendSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('settings', settingsPayload());
}

function createSettingsWindow() {
  settingsWin = new BrowserWindow({
    width: SETTINGS_W,
    height: settingsH,
    // Sizes are the page's size. Sizing the outer frame made the flyout grow
    // a few px on every open at 125% scaling.
    useContentSize: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundMaterial: 'acrylic',   // same material as Windows' own tray flyouts
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js') },
  });
  settingsWin.loadFile('settings.html');
  // Closing the tray overflow popup can blur us right after showing; ignore that.
  settingsWin.on('blur', () => { if (Date.now() - settingsShownAt > 400) hideSettings(); });
}

// Like Windows' own tray flyouts (Quick Settings, notifications): in the
// corner of the work area on the tray's side, 12 px from the screen edge and
// the taskbar. Taller than the work area: the page scrolls. Opened by a link
// with a position: there instead, for as long as it stays open, also when the
// page gets taller (link.js place).
function placeSettings() {
  if (!tray || !settingsWin || settingsWin.isDestroyed()) return;
  if (settingsAt) {
    const area = screen.getDisplayNearestPoint(settingsAt).workArea;
    setSettingsBounds(link.place(area, settingsAt, SETTINGS_W, settingsH, SETTINGS_MARGIN));
    return;
  }
  const icon = tray.getBounds();
  const center = { x: icon.x + icon.width / 2, y: icon.y + icon.height / 2 };
  const work = screen.getDisplayNearestPoint(center).workArea;
  const m = SETTINGS_MARGIN;
  const w = SETTINGS_W;
  const h = Math.round(Math.min(settingsH, work.height - m * 2));
  const right = center.x >= work.x + work.width / 2;
  const below = center.y < work.y + work.height / 2; // taskbar at the top
  setSettingsBounds({
    x: Math.round(right ? work.x + work.width - w - m : work.x + m),
    y: Math.round(below ? work.y + m : work.y + work.height - h - m),
    width: w,
    height: h,
  });
}

function setSettingsBounds(b) {
  const now = settingsWin.getContentBounds();
  if (b.x !== now.x || b.y !== now.y || b.width !== now.width || b.height !== now.height) {
    settingsWin.setContentBounds(b);
  }
}

// Whether the tray icon is on the taskbar; the user can also change it in
// Windows settings, so re-read it each time the flyout opens.
let trayShown = false;
async function refreshTrayShown() {
  if (STORE) return;
  trayShown = await isPromoted(TRAY_GUID);
  sendSettings();
}

// at: where a link wants its top left corner; without, next to the tray.
function showSettings(at = null) {
  settingsAt = at;
  dropletTab.reset();
  if (!settingsWin || settingsWin.isDestroyed()) createSettingsWindow();
  clearTimeout(settingsHideTimer); // shown again while fading out
  settingsHideTimer = null;
  refreshTrayShown();
  refreshClaude();
  sendSettings();
  placeSettings();
  settingsShownAt = Date.now();
  settingsWin.show();
  settingsWin.focus();
  settingsWin.webContents.send('settings-shown');
  log('settings shown at', settingsWin.getBounds(), 'tray', tray.getBounds(), 'focused', settingsWin.isFocused());
}

// The page fades its content out before the window hides. Windows shows a
// window's last frame when it comes back, so the next open starts from the
// empty panel and fades the content in, like Windows' own flyouts.
function hideSettings() {
  if (!settingsWin || settingsWin.isDestroyed() || !settingsWin.isVisible() || settingsHideTimer) return;
  log('settings hidden');
  settingsHiddenAt = Date.now();
  settingsWin.webContents.send('settings-hiding');
  settingsHideTimer = setTimeout(() => {
    settingsHideTimer = null;
    settingsAt = null;
    dropletTab.reset();
    sendSettings(); // hidden: the next open starts on our own tab
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.hide();
  }, SETTINGS_FADE_OUT_MS);
  if (previewing) closeIsland();
}

function toggleSettings() {
  // Clicking the tray icon blurs the flyout first; don't reopen it right away.
  if (Date.now() - settingsHiddenAt < 300) return;
  if (settingsWin && !settingsWin.isDestroyed() && settingsWin.isVisible()) hideSettings();
  else showSettings();
}

// Hold the island open on the primary display so look changes show live.
function preview() {
  if (isOpen) return;
  pinned = true;
  openIsland(screen.getPrimaryDisplay());
  previewing = true;
}

// ---- tray ------------------------------------------------------------------

// A stable GUID lets Windows recognise the icon across restarts, so its
// "always show" choice sticks (how it is made: edition.js).
const TRAY_GUID = edition.trayGuid(process.execPath, STORE);

function trayTooltip() {
  const m = media.state;
  if (!m || m.none || !m.title) return 'island';
  const line = m.artist ? `${m.title} · ${m.artist}` : m.title;
  return `island\n${line}`.slice(0, 127); // Windows caps tooltips at 127 chars
}

function createTray() {
  tray = new Tray(trayImage(theme.dark), TRAY_GUID);
  tray.setToolTip(trayTooltip());
  // Left click: settings flyout. Right click: menu.
  tray.on('click', toggleSettings);
  const menu = () => Menu.buildFromTemplate([
    ...(updater.state.status === 'ready'
      ? [{ label: `Restart to update to ${updater.state.version}`, click: installUpdate }, { type: 'separator' }]
      : []),
    { label: 'Settings', click: () => showSettings() },
    { label: 'Pin island open (Ctrl+Alt+I)', click: togglePinned },
    { type: 'separator' },
    { label: 'Quit (Ctrl+Alt+Q)', click: () => app.quit() },
  ]);
  tray.on('right-click', () => tray.popUpContextMenu(menu()));
  // Show the icon on the taskbar instead of the ^ overflow, once. After
  // that it's the user's call, from our settings or Windows' own. The Store
  // package can't: its registry writes never reach Explorer.
  if (!STORE && !settings.values.trayPromotedGuids.includes(TRAY_GUID)) {
    setPromoted(TRAY_GUID, true).then((ok) => {
      log('tray promoted:', ok, TRAY_GUID);
      if (ok) {
        settings.update({ trayPromotedGuids: [...settings.values.trayPromotedGuids, TRAY_GUID].slice(-10) });
        sendSettings();
      }
    });
  }
}

function registerShortcut(accel, fn) {
  if (globalShortcut.register(accel, fn)) return true;
  console.warn(`[island] could not register ${accel}, another app is using it`);
  return false;
}

// ---- IPC -------------------------------------------------------------------

ipcMain.on('debug', (_e, msg) => log('renderer:', String(msg)));

// Renderer timings for island.log. An open is logged when slow, or in the
// minutes after a wake (resume, unlock, stall), where the slow ones were seen.
ipcMain.on('diag', (_e, m) => {
  if (!m || typeof m !== 'object') return;
  const ms = (v) => Math.round(Number(v)) || 0;
  if (m.kind === 'open') {
    const ipc = openAskedAt ? ms(m.recvAt) - openAskedAt : 0;
    const wait = ms(m.wait), first = ms(m.first);
    const slow = ipc >= 100 || wait >= 100 || first >= 100;
    log('open timing: ipc', ipc, 'page', m.vis, 'class after', wait, 'first frame', first);
    if (slow || Date.now() - wokeAt < 3 * 60 * 1000) {
      diag.write(`open: ipc ${ipc} ms, page ${m.vis === 'hidden' ? 'hidden' : 'visible'}, `
        + `class after ${wait} ms, first frame ${first} ms${slow ? ' (slow)' : ''}`);
    }
  } else if (m.kind === 'text') {
    diag.write('page:', String(m.text).slice(0, 16384));
  }
});

ipcMain.on('hold', (_e, on) => {
  held = !!on && isOpen;
  log('hold', held);
});

ipcMain.on('media-cmd', (_e, cmd) => {
  log('media-cmd', cmd);
  media.command(String(cmd));
});

// Song name clicked: bring the playing app's window forward.
ipcMain.on('open-player', async () => {
  const player = media.state && !media.state.none ? media.state.app : '';
  if (!player) return;
  let r;
  try { r = await ctl.activate(player); } catch (e) { r = 'none'; log('islandctl unavailable:', e.message); }
  if ((r === 'none' || r === 'failed') && isSpotify(player)) {
    shell.openExternal('spotify:').catch((e) => log('open spotify: failed:', e.message));
    r += ', opened spotify:';
  }
  diag.write('open-player', player, r);
});

// Artist name clicked: the profile when the list knows the artist, else Spotify's search.
// The page sends an index; the name and ID come from main's own media state.
ipcMain.on('open-artist', (_e, i) => {
  const target = artistTarget(media.state, Number(i));
  if (!target) return;
  shell.openExternal(target).catch((e) => log('open-artist failed:', e.message));
  diag.write('open-artist', target.startsWith('spotify:artist:') ? 'profile' : 'search');
});

extras.on('change', (p) => send('spotify', p));
// For island.log: only when it starts or stops working (no titles).
let spotifyRead = '';
extras.on('read', (r) => {
  log('spotify read:', r.result, r.ms, 'ms', r.late ? '(late)' : '');
  if (r.late || r.result === spotifyRead) return;
  if (spotifyRead || r.result !== 'ok') diag.write('spotify queue:', r.result, r.ms, 'ms');
  spotifyRead = r.result;
});
ipcMain.on('spotify-refresh', () => extras.refresh());
// The page sends only numbers; the songs they stand for are in main's own copy.
ipcMain.handle('spotify-jump', async (_e, m) => {
  const ok = await extras.jump(m && m.rev, m && m.n);
  diag.write('spotify jump', (m && m.n) + 1, ok ? 'ok' : 'not done');
  return ok;
});
ipcMain.on('spotify-like', async (_e, m) => {
  const ok = await extras.like(m && m.song, !!(m && m.on));
  diag.write('spotify like', ok ? 'ok' : 'not done');
});

ipcMain.handle('snapshot', async () => {
  // Waited for first: with the media state taken before it, the page could get "nothing
  // playing" after the events for a song that started meanwhile.
  const shelfItems = await shelfPayload();
  return {
    config: config(), media: media.state, art: media.art, shelf: shelfItems, activity: activityPayload(),
    privacy: privacyPayload(), spotify: extras.payload,
  };
});

// Camera and mic in use (smtc.exe watches Windows' privacy records): the dot,
// and with the setting on, a small notch while the island is closed.
function privacyPayload() {
  const s = settings.values;
  const p = media.privacy || { cam: [], mic: [] };
  if (!s.privacyDot) return { cam: [], mic: [], closed: false };
  return { cam: p.cam, mic: p.mic, closed: s.privacyClosed };
}

let privacyCounts = '';
function sendPrivacy() {
  const p = privacyPayload();
  const counts = `${p.cam.length}/${p.mic.length}`;
  if (counts !== privacyCounts) { privacyCounts = counts; diag.write('privacy: camera', p.cam.length, 'mic', p.mic.length); }
  // The window is first shown on the first open; the closed notch may come before that.
  // Re-assert topmost like a peek does: another topmost window may sit above us.
  if (p.closed && (p.cam.length || p.mic.length) && ready && !isOpen && win && !win.isDestroyed()) {
    if (!win.isVisible()) {
      const d = screen.getPrimaryDisplay();
      current = d;
      win.setBounds(windowBounds(d));
      win.showInactive();
    }
    win.setAlwaysOnTop(true, 'screen-saver');
  }
  send('privacy', p);
}
media.on('privacy', sendPrivacy);

// ---- file shelf --------------------------------------------------------------

const thumbs = new Map(); // path -> data URL

async function thumbFor(item) {
  if (thumbs.has(item.path)) return thumbs.get(item.path);
  let img = null;
  try {
    // Windows shell thumbnail: real previews for images, videos, PDFs; icons otherwise.
    img = await nativeImage.createThumbnailFromPath(item.path, { width: 112, height: 112 });
  } catch {}
  if (!img || img.isEmpty()) {
    try { img = await app.getFileIcon(item.path, { size: 'large' }); } catch {}
  }
  const url = img && !img.isEmpty() ? img.toDataURL() : null;
  thumbs.set(item.path, url);
  return url;
}

async function shelfPayload() {
  return Promise.all(shelf.items.map(async (i) => ({
    id: i.id, name: i.name, dir: i.dir, thumb: await thumbFor(i),
  })));
}

async function sendShelf() {
  send('shelf', await shelfPayload());
}

shelf.on('change', () => {
  for (const p of thumbs.keys()) if (!shelf.items.some((i) => i.path === p)) thumbs.delete(p);
  sendShelf();
  sendSettings(); // file count in the flyout
});

ipcMain.on('shape-size', (_e, h) => {
  const v = Number(h);
  if (Number.isFinite(v)) shapeH = Math.min(SHAPE_H + SHELF_H, Math.max(SHAPE_H, v));
});

ipcMain.on('shelf-add', (_e, paths) => {
  if (Array.isArray(paths)) log('shelf added', shelf.add(paths));
});

ipcMain.on('shelf-add-data', (_e, file) => {
  if (file && file.bytes) log('shelf data', file.name, shelf.addData(file.name, file.bytes));
});

ipcMain.on('shelf-remove', (_e, id) => shelf.remove(String(id)));
ipcMain.on('shelf-clear', () => shelf.clear());

ipcMain.on('shelf-open', (_e, id) => {
  const item = shelf.get(String(id));
  if (item) shell.openPath(item.path).then((err) => log('shelf open', item.name, err || 'ok'));
});

// Drag files out of the shelf into any app or folder. Windows decides copy
// or move like Explorer does; moved files drop off the shelf afterwards.
ipcMain.on('shelf-drag', async (e, ids) => {
  const items = (Array.isArray(ids) ? ids : []).map((id) => shelf.get(String(id))).filter(Boolean)
    .filter((i) => fs.existsSync(i.path));
  if (!items.length) return;
  let icon = nativeImage.createFromDataURL((await thumbFor(items[0])) || '');
  if (icon.isEmpty()) icon = await app.getFileIcon(items[0].path, { size: 'normal' });
  else icon = icon.resize({ width: 64 });
  log('shelf drag', items.map((i) => i.name));
  e.sender.startDrag({ file: items[0].path, files: items.map((i) => i.path), icon });
  setTimeout(() => shelf.prune(), 500);
});

ipcMain.handle('settings-get', () => settingsPayload());

ipcMain.on('settings-set', (_e, patch) => {
  if (!patch || typeof patch !== 'object') return;
  const looks = ['glass', 'transparency', 'songColor'].some((k) => k in patch);
  const updatesOn = patch.autoUpdate === true && !settings.values.autoUpdate;
  settings.update(patch);
  if (looks) preview();
  if (updatesOn) autoCheck();
  applyConfig();
  if ('privacyDot' in patch || 'privacyClosed' in patch) sendPrivacy();
  if ('claudeUsagePos' in patch) sendActivity();
  if ('connectionPeeks' in patch) refreshPipe();
});

ipcMain.on('settings-action', (_e, action) => {
  if (action === 'quit') app.quit();
  else if (action === 'hide') hideSettings();
  else if (action === 'pin') {
    if (previewing) { previewing = false; pinned = true; } // keep the preview open for good
    else togglePinned();
    sendSettings();
  } else if (action === 'start-with-windows-on' || action === 'start-with-windows-off') {
    if (STORE) return;
    app.setLoginItemSettings({ ...loginItem(), openAtLogin: action.endsWith('-on') });
    sendSettings();
  } else if (action === 'startup-apps') {
    // Store build: Windows owns the startup task's switch
    shell.openExternal('ms-settings:startupapps').catch((e) => log('startup settings:', e.message));
  } else if (action === 'tray-shown-on' || action === 'tray-shown-off') {
    if (STORE) return;
    setPromoted(TRAY_GUID, action.endsWith('-on')).then(refreshTrayShown);
  } else if (action === 'shelf-clear') {
    shelf.clear();
  } else if (action === 'tab-island') {
    dropletTab.reset();
    sendSettings();
  } else if (action === 'tab-droplet') {
    dropletTab.show();
  } else if (action === 'droplet-on') {
    if (droplet.installed(app)) dropletTab.start();
  } else if (action === 'droplet-install') {
    shell.openExternal(droplet.DOWNLOAD_PAGE).catch((e) => log('droplet page:', e.message));
  } else if (action === 'update-check') {
    if (UPDATES) updater.check();
  } else if (action === 'update-install') {
    installUpdate();
  } else if ((action === 'claude-on' && hookExe && !aliasOff()) || action === 'claude-off') {
    try {
      if (action === 'claude-on') claudeHooks.connect(hookExe);
      else claudeHooks.disconnect();
      claudeError = '';
      log('claude hooks', action);
    } catch (e) {
      // e.g. settings.json that is not valid JSON: left untouched
      claudeError = e.message;
      log('claude hooks failed:', e.message);
    }
    refreshClaude();
    sendSettings();
    sendActivity();
  }
});

// ---- live activities --------------------------------------------------------------

hub.on('peek', showPeek);
hub.on('banner', (b) => send('banner', b));
hub.on('sessions', sendActivity);

ipcMain.on('peek-click', (_e, id) => hub.jump(String(id)));
ipcMain.on('peek-dismiss', (_e, id) => hub.dismiss(String(id), false));
ipcMain.on('activity-jump', (_e, id) => hub.jump(String(id)));
ipcMain.on('activity-dismiss', (_e, id) => hub.dismiss(String(id), true));
// Allow / Always allow / Deny for a permission prompt (validated by the hub).
// False when the hub refused it (answered in the terminal meanwhile).
ipcMain.handle('activity-answer', (_e, id, answer) => hub.answer(String(id), String(answer)));
// Review from a permission peek whose command doesn't fit: the page shows it whole.
// Opened like a hover (the cursor is on the peek), so it closes when the cursor leaves.
ipcMain.on('activity-review', () => {
  if (peek) openIsland(peekDisplay || screen.getPrimaryDisplay(), 2);
});

// Locked or asleep: peeks wait (the lock screen is another desktop anyway).
let screenLocked = false;
let suspended = false;
const updateLocked = () => hub.setLocked(screenLocked || suspended);

// The page reports its natural height (not the window's), so this settles
// instead of feeding back. Placed while hidden too, so it opens already sized.
ipcMain.on('settings-size', (_e, h) => {
  const v = Math.round(Number(h));
  if (!Number.isFinite(v) || v === settingsH) return;
  settingsH = Math.min(Math.max(v, 200), 1200);
  placeSettings();
});

media.on('state', (s) => {
  log('media', s.none ? 'none' : `${s.status} "${s.title}"`);
  // Same object as media.state, so the snapshot carries the artists too.
  s.artists = undefined;
  if (!s.none && isSpotify(s.app)) {
    if (!artistsChecked) { artistsChecked = true; log('artists list', artistIndex.available ? 'found' : 'missing'); }
    s.artists = artists.resolve(s.artist);
  }
  send('media-state', s);
  extras.update({ open: isOpen, media: s });
  if (tray) tray.setToolTip(trayTooltip());
});
media.on('art', (a) => send('media-art', a));
media.on('error', (e) => log('media:', e.message));
// Music and the camera/mic dot stop while smtc.exe is down: worth a trace in island.log.
// After it gives up it retries once a minute; those tries stay out of the log.
media.on('exit', (code) => {
  if (media.gaveUp) return;
  diag.write('smtc.exe exited:', code, media.restarts >= 5 ? '(giving up; retrying every minute)' : '');
});

// ---- app -------------------------------------------------------------------

app.whenReady().then(async () => {
  // `--start-with-windows on|off`: set the login item for this exe (scripts, installs).
  const sww = ARGS.indexOf('--start-with-windows');
  if (!STORE && sww >= 0 && ['on', 'off'].includes(ARGS[sww + 1])) {
    app.setLoginItemSettings({ ...loginItem(), openAtLogin: ARGS[sww + 1] === 'on' });
  }
  upgradeLoginItem();
  diag.write('start', app.getVersion(), app.isPackaged ? 'installed' : 'dev',
    ARGS.includes('--login') ? 'at sign-in' : '', STORE ? 'from the Store' : '');
  settings.load();
  shelf.load();
  theme = await readTheme();
  createWindow();
  createTray();
  createSettingsWindow();
  if (ARGS.includes('--settings') || (startLink && startLink.ok)) {
    settingsWin.webContents.once('did-finish-load', () => setTimeout(() => showSettings(startLink && startLink.at), 300));
  }
  media.start();
  refreshClaude(); // opens the pipe when Claude Code or droplet needs it
  ctl.path().then((exe) => {
    hookExe = edition.hookExe(exe, STORE, process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'));
    refreshClaude();
    sendSettings();
  })
    .catch((e) => log('islandctl unavailable:', e.message));
  // Store build: Windows drew a pink border around the screen whenever the glass
  // captured it (friends saw it on 1.0.1). A packaged app may turn the border
  // off only with the user's consent (islandctl borderless) and the
  // graphicsCaptureWithoutBorder capability (store/appxmanifest.xml).
  if (STORE) {
    borderless = ctl.borderless().then((r) => {
      borderless = null;
      log('borderless capture:', r);
      diag.write('borderless capture:', r);
    });
  }
  // Windows sends lock-screen and unlock-screen twice, a few ms apart (island.log
  // showed every lock and unlock doubled): drop a repeat of the same event within 1 s.
  const power = (name, fn) => {
    let last = 0;
    powerMonitor.on(name, () => {
      const now = Date.now();
      if (now - last < 1000) return;
      last = now;
      fn();
    });
  };
  power('lock-screen', () => { screenLocked = true; updateLocked(); diag.write('lock'); });
  power('unlock-screen', () => { screenLocked = false; updateLocked(); wake('unlock'); });
  power('suspend', () => { suspended = true; updateLocked(); diag.write('suspend'); });
  power('resume', () => { suspended = false; updateLocked(); wake('resume'); });
  app.on('child-process-gone', (_e, d) => diag.write('child process gone:', d.type, d.reason, d.exitCode));
  setInterval(tick, TICK_MS);
  if (UPDATES) {
    // A minute in: the installer that just updated island has exited by then.
    setTimeout(() => { updater.clean(); autoCheck(); }, 60 * 1000);
    setInterval(autoCheck, UPDATE_EVERY_MS);
    setInterval(installWhenIdle, 60 * 1000);
  }
  registerShortcut('Control+Alt+I', togglePinned);
  registerShortcut('Control+Alt+Q', () => app.quit());
  // Right after a glitch: a mark in island.log, plus the page's last swipes.
  registerShortcut('Control+Alt+D', () => {
    diag.write('mark (Ctrl+Alt+D)', isOpen ? 'island open' : 'island closed');
    send('diag-dump');
  });
  nativeTheme.on('updated', refreshTheme);
  const displaysChanged = () => {
    sourceIds.clear();
    if (isOpen) closeIsland();
  };
  screen.on('display-removed', displaysChanged);
  screen.on('display-added', displaysChanged);
  screen.on('display-metrics-changed', () => sourceIds.clear());
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  media.stop();
  hub.stop();
  settings.save();
  diag.write('quit');
  diag.flush();
});
