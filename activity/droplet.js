// droplet, the Control Center app (github.com/Prahaar123/droplet), as far as
// island knows it. The two are separate programs that open each other's settings,
// and droplet reports Wi-Fi and Bluetooth connections on island's pipe. Its
// docs/ISLAND-LINK.md is the spec.

const SCHEME = 'prahaar-droplet';
const EXE = 'droplet';      // droplet.exe, from its installer and from the Store

const KINDS = new Set(['wifi', 'bt']);
const MAX_LINE = 4096;
const MAX_NAME_IN = 248;    // the longest Bluetooth name; Wi-Fi's are shorter
const MAX_NAME = 60;        // shown
const MAX_AGE_MS = 60000;

// A line from droplet, going by its text: known before parsing, so that its
// lines count against their own limit (hub.js). A quote inside a JSON string is
// escaped, so text in a message can't look like this.
const isLine = (line) => /"src"\s*:\s*"droplet"/.test(line);

// { kind, name, connected } from one line, or null when any of it is not exactly
// as agreed. The name is text from outside (anyone can name a network): only for
// showing, as text.
function parseConnection(line, now = Date.now()) {
  if (line.length > MAX_LINE) return null;
  let m;
  try { m = JSON.parse(line); } catch { return null; }
  if (!m || m.v !== 1 || m.src !== 'droplet' || m.event !== 'Connection') return null;
  if (!KINDS.has(m.kind) || typeof m.connected !== 'boolean') return null;
  if (!Number.isFinite(m.t) || Math.abs(m.t - now) > MAX_AGE_MS) return null;
  if (typeof m.name !== 'string' || m.name.length > MAX_NAME_IN) return null;
  const name = [...m.name.trim()].slice(0, MAX_NAME).join(''); // whole characters, no half emoji
  return name ? { kind: m.kind, name, connected: m.connected } : null;
}

// Installed: its link is registered, by its installer or its Store package. Asked
// every time, never kept: it can come and go while island runs.
const installed = (app) => app.getApplicationNameForProtocol(`${SCHEME}://`) !== '';

// Its settings with their top left corner there (DIP). Starts droplet when it isn't running.
const settingsLink = (x, y) => `${SCHEME}://settings?x=${Math.round(x)}&y=${Math.round(y)}`;

module.exports = { isLine, parseConnection, installed, settingsLink, EXE };
