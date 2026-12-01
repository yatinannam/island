// Builds and runs media/smtc.exe, and turns its JSON lines into events.
// The exe is compiled on first run with the C# compiler that ships with
// Windows, so there is no native module or SDK to install.

const { execFile, spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const SRC = path.join(__dirname, 'smtc.cs');
const BIN_DIR = path.join(__dirname, 'bin');
const EXE = path.join(BIN_DIR, 'smtc.exe');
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
    const args = [
      '/nologo', '/optimize+', '/target:exe', `/out:${EXE}`,
      `/r:${path.join(FW, 'System.Runtime.dll')}`,
      `/r:${path.join(FW, 'System.Runtime.InteropServices.WindowsRuntime.dll')}`,
      `/r:${path.join(WINMD, 'Windows.Foundation.winmd')}`,
      `/r:${path.join(WINMD, 'Windows.Media.winmd')}`,
      `/r:${path.join(WINMD, 'Windows.Storage.winmd')}`,
      SRC,
    ];
    execFile(path.join(FW, 'csc.exe'), args, { windowsHide: true }, (err, stdout) => {
      if (err) reject(new Error(`csc failed: ${stdout || err.message}`));
      else resolve(EXE);
    });
  });
}

// App names from a privacy line: strings only, at most 20, each cut to 100
// chars. Anything that is not an array counts as none.
function appNames(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((s) => typeof s === 'string' && s.length > 0).slice(0, 20).map((s) => s.slice(0, 100));
}

const FAST_RETRIES = 5;

class MediaHelper extends EventEmitter {
  // exe: a prebuilt smtc.exe (the packaged app ships one); otherwise it is
  // compiled on first run into media/bin. retryMs / slowRetryMs: restart
  // backoff (tests make them short).
  constructor({ exe, retryMs = 1000, slowRetryMs = 60 * 1000 } = {}) {
    super();
    this.exe = exe || null;
    this.proc = null;
    this.state = { none: true };
    this.art = null;
    // Apps using the camera / microphone right now (display names).
    this.privacy = { cam: [], mic: [] };
    this.restarts = 0;
    this.retryMs = retryMs;
    this.slowRetryMs = slowRetryMs;
    this.retryTimer = null;
    this.gaveUp = false;
    this.stopped = false;
  }

  async start() {
    if (!this.exe) {
      try {
        this.exe = await build();
      } catch (e) {
        this.emit('error', e);
        return;
      }
    }
    this.spawn();
  }

  spawn() {
    this.retryTimer = null;
    if (this.stopped) return;
    let proc;
    try {
      proc = spawn(this.exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) { // a file that is not a program throws right away
      this.emit('error', e);
      this.restart(e.code || 'error');
      return;
    }
    this.proc = proc;
    let ended = false;
    const end = (code) => {
      if (ended) return;
      ended = true;
      if (this.proc === proc) this.proc = null;
      if (!this.stopped) this.restart(code);
    };
    // A missing or blocked exe (an antivirus quarantine) fails here instead of
    // exiting; without a listener it was an uncaught error in the main process.
    proc.on('error', (e) => { this.emit('error', e); end(e.code || 'error'); });
    proc.on('exit', (code) => end(code));
    // A command written just as it exits fails on the closed pipe; the exit restarts it.
    proc.stdin.on('error', () => {});
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => this.onLine(line));
    proc.stderr.on('data', (d) => this.emit('error', new Error(String(d))));
  }

  // Restart with backoff. After a few fast failures it shows nothing playing and
  // no camera or mic (not the last song and dot forever) and tries once a minute.
  restart(code) {
    this.emit('exit', code);
    if (this.restarts < FAST_RETRIES) {
      this.restarts++;
      this.retryTimer = setTimeout(() => this.spawn(), this.retryMs * this.restarts);
      return;
    }
    if (!this.gaveUp) {
      this.gaveUp = true;
      this.emit('error', new Error(`smtc.exe keeps exiting (code ${code})`));
      this.state = { none: true };
      this.art = null;
      this.emit('state', this.state);
      this.privacy = { cam: [], mic: [] };
      this.emit('privacy', this.privacy);
    }
    this.retryTimer = setTimeout(() => this.spawn(), this.slowRetryMs);
  }

  onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.type === 'state') {
      this.restarts = 0;
      this.gaveUp = false;
      delete msg.type;
      this.state = msg;
      this.emit('state', msg);
    } else if (msg.type === 'art') {
      this.art = msg.data ? { key: msg.key, url: `data:${msg.mime || 'image/jpeg'};base64,${msg.data}` } : { key: msg.key, url: null };
      this.emit('art', this.art);
    } else if (msg.type === 'privacy') {
      this.privacy = { cam: appNames(msg.cam), mic: appNames(msg.mic) };
      this.emit('privacy', this.privacy);
    } else if (msg.type === 'error') {
      this.emit('error', new Error(msg.message));
    }
  }

  command(cmd) {
    if (!/^(toggle|next|prev|seek \d+)$/.test(cmd)) return;
    if (this.proc && this.proc.stdin.writable) this.proc.stdin.write(cmd + '\n');
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    if (this.proc) this.proc.stdin.end();
  }
}

module.exports = { MediaHelper, build, EXE };
