// Builds activity/bin/islandctl.exe (like media/smtc.exe: with the C# compiler
// that ships with Windows) and runs its one-shot commands for the main process.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, 'islandctl.cs');
const BIN_DIR = path.join(__dirname, 'bin');
const EXE = path.join(BIN_DIR, 'islandctl.exe');
const FW = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const WINMD = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WinMetadata');

function needsBuild() {
  try {
    return fs.statSync(EXE).mtimeMs < fs.statSync(SRC).mtimeMs;
  } catch {
    return true;
  }
}

function build() {
  return new Promise((resolve, reject) => {
    if (!needsBuild()) return resolve(EXE);
    fs.mkdirSync(BIN_DIR, { recursive: true });
    // The WinRT references are for `borderless` only; they load only when it runs.
    const args = [
      '/nologo', '/optimize+', '/target:winexe', `/out:${EXE}`,
      `/r:${path.join(FW, 'System.Runtime.dll')}`,
      `/r:${path.join(FW, 'System.Runtime.InteropServices.WindowsRuntime.dll')}`,
      `/r:${path.join(WINMD, 'Windows.Foundation.winmd')}`,
      `/r:${path.join(WINMD, 'Windows.Graphics.winmd')}`,
      `/r:${path.join(WINMD, 'Windows.Security.winmd')}`,
      SRC,
    ];
    execFile(path.join(FW, 'csc.exe'), args, { windowsHide: true }, (err, stdout) => {
      if (err) reject(new Error(`csc failed: ${stdout || err.message}`));
      else resolve(EXE);
    });
  });
}

class Ctl {
  // exe: the packaged app ships one in resources; otherwise built on first use.
  constructor({ exe } = {}) {
    this.exe = exe || null;
  }

  async path() {
    if (!this.exe) this.exe = await build();
    return this.exe;
  }

  async run(args, timeout = 2000) {
    const exe = await this.path();
    return new Promise((resolve) => {
      execFile(exe, args, { windowsHide: true, timeout }, (_err, stdout) => resolve(String(stdout || '')));
    });
  }

  // { quns, dnd, fg, fgRoot } or null
  async state() {
    try { return JSON.parse(await this.run(['state'])); } catch { return null; }
  }

  // Whether a program runs in this Windows session, by its exe name without ".exe".
  async running(name) {
    if (typeof name !== 'string' || !/^[\w-]{1,40}$/.test(name)) return false;
    try { return (await this.run(['running', name])).trim() === 'yes'; } catch { return false; }
  }

  async focus(hwnd) {
    if (!Number.isSafeInteger(hwnd) || hwnd <= 0) return false;
    return (await this.run(['focus', String(hwnd)])).trim() === 'ok';
  }

  // Brings the window of the app with this media app id (Windows' AppUserModelID
  // for the player) to the front: 'ok' | 'failed' | 'launched' (a packaged app
  // with no window was started) | 'none'.
  async activate(aumid) {
    if (typeof aumid !== 'string' || aumid.length === 0 || aumid.length > 256) return 'none';
    // Longer than other commands: starting a packaged app can take a few seconds.
    const out = (await this.run(['activate', aumid], 5000)).trim();
    return ACTIVATE_RESULTS.has(out) ? out : 'none';
  }

  // Store build: asks Windows to capture the screen without its colored border
  // (islandctl borderless). Up to a minute: Windows may ask the user first.
  async borderless() {
    const out = (await this.run(['borderless'], 65000)).trim();
    return BORDERLESS_RESULTS.has(out) ? out : 'failed';
  }
}

const ACTIVATE_RESULTS = new Set(['ok', 'failed', 'launched', 'none']);
const BORDERLESS_RESULTS = new Set(['Allowed', 'DeniedByUser', 'DeniedBySystem', 'NotDeclaredByApp', 'UserPromptRequired',
  'timeout', 'failed', 'unsupported']);

module.exports = { Ctl, build, EXE };
