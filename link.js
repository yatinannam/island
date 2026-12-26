// The one link other programs can open island with. droplet, the Control Center
// app, uses it to show island's settings where its own were:
//
//   yatin-island://settings              as a click on the tray icon
//   yatin-island://settings?x=100&y=200  with its top left corner there (DIP)
//
// Any website can open it too. So it only ever shows the settings: anything that
// is not exactly this is ignored, and whatever else comes on the same command
// line (a `--quit`, a `--start-with-windows on`) does not count (main.js).

const SCHEME = 'yatin-island:';
const MAX_LENGTH = 64;
const SETTINGS = /^yatin-island:\/\/settings\/?(\?.*)?$/i;
const POSITION = /^\?x=(-?\d{1,5})&y=(-?\d{1,5})$/;

// { at: null } or { at: { x, y } }; null when it is not a link island takes.
function parse(url) {
  if (typeof url !== 'string' || url.length > MAX_LENGTH) return null;
  const link = SETTINGS.exec(url);
  if (!link) return null;
  if (!link[1]) return { at: null };
  const pos = POSITION.exec(link[1]);
  return pos ? { at: { x: Number(pos[1]) + 0, y: Number(pos[2]) + 0 } } : null; // + 0: no -0
}

// What a command line asks for. null: no link in it. { ok: false }: a link that
// is not valid, so nothing at all may happen. { ok: true, at }: the settings.
function fromArgs(argv) {
  const url = argv.slice(1).find((a) => typeof a === 'string' && a.toLowerCase().startsWith(SCHEME));
  if (url === undefined) return null;
  const link = parse(url);
  return link ? { ok: true, at: link.at } : { ok: false };
}

// The bounds of a window of w x h opened at `at`, by the rule droplet has too, so
// the tabs stay put when one app's settings take the other's place: the top edge
// stays where it was asked, and a page too tall for the room below it, down to
// `margin` above the work area's end, gets a shorter window and scrolls. It moves
// up only when less than MIN_ROOM would be left, and sideways to fit the screen.
const MIN_ROOM = 240;
function place(work, at, w, h, margin = 0) {
  const clamp = (v, min, max) => Math.max(min, Math.min(v, max));
  const bottom = work.y + work.height - margin;
  const y = clamp(at.y, work.y, bottom - Math.min(h, MIN_ROOM));
  return { x: clamp(at.x, work.x, work.x + work.width - w), y, width: w, height: Math.min(h, bottom - y) };
}

module.exports = { parse, fromArgs, place };
