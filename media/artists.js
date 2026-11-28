// Artist names -> Spotify artist IDs, from the list scripts/build-artists.js builds
// out of MusicBrainz data (media/artists.tsv; resources/artists.tsv when packaged).
// Lines are `key\tid`, sorted by the key's UTF-8 bytes; key = normalize(name),
// id `*` = a name several artists share. A lookup binary-searches the file by byte
// offset with a few small reads: nothing is loaded or kept in memory.
const fs = require('fs');

const SPOTIFY_ID = /^[0-9A-Za-z]{22}$/;
const CHUNK = 512;

// Shared with the build script, so list keys and lookups agree.
function normalize(name) {
  return String(name == null ? '' : name)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function read(fd, at, n) {
  const buf = Buffer.allocUnsafe(n);
  return buf.subarray(0, fs.readSync(fd, buf, 0, n, at));
}

// The first whole line that starts at or after `pos`: { key, id } (key as bytes), or null.
function lineFrom(fd, pos, size) {
  let start = pos;
  if (pos > 0) {
    start = -1;
    for (let at = pos - 1; at < size;) {
      const buf = read(fd, at, CHUNK);
      if (!buf.length) break;
      const nl = buf.indexOf(10);
      if (nl !== -1) { start = at + nl + 1; break; }
      at += buf.length;
    }
  }
  if (start < 0 || start >= size) return null;
  const parts = [];
  for (let at = start; at < size;) {
    const buf = read(fd, at, CHUNK);
    if (!buf.length) break;
    const nl = buf.indexOf(10);
    parts.push(nl === -1 ? buf : buf.subarray(0, nl));
    if (nl !== -1) break;
    at += buf.length;
  }
  const line = Buffer.concat(parts);
  const tab = line.indexOf(9);
  if (tab === -1) return { key: line, id: '' };
  return { key: line.subarray(0, tab), id: line.toString('utf8', tab + 1).trim() };
}

class ArtistIndex {
  constructor(file) {
    this.file = file;
  }

  // False when the list is missing or empty (links then use Spotify's search).
  get available() {
    try { return fs.statSync(this.file).size > 0; } catch { return false; }
  }

  // { id } for a known name (id null when several artists share it), or null.
  find(name) {
    const key = Buffer.from(normalize(name), 'utf8');
    if (!key.length) return null;
    let fd = null;
    try {
      fd = fs.openSync(this.file, 'r');
      const size = fs.fstatSync(fd).size;
      // Smallest offset whose next line's key is >= key; keys only grow with the offset.
      let lo = 0, hi = size;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const l = lineFrom(fd, mid, size);
        if (!l || Buffer.compare(l.key, key) >= 0) hi = mid; else lo = mid + 1;
      }
      const l = lineFrom(fd, lo, size);
      if (!l || Buffer.compare(l.key, key) !== 0) return null;
      return { id: SPOTIFY_ID.test(l.id) ? l.id : null };
    } catch {
      return null;
    } finally {
      if (fd !== null) try { fs.closeSync(fd); } catch {}
    }
  }
}

// Spotify gives Windows only a song's first artist ("AP Dhillon" for a song it
// credits to "AP Dhillon, Shinda Kahlon"; checked 2026-11-28), so the whole text
// is one name: a comma is part of it, as in "Tyler, The Creator".
// Media state arrives every few seconds for the same song: look up once per text.
class ArtistResolver {
  constructor(index) {
    this.index = index;
    this.text = null;
    this.result = [];
  }

  resolve(text) {
    const t = String(text == null ? '' : text);
    if (t !== this.text) {
      this.text = t;
      const name = t.trim();
      const hit = name ? this.index.find(name) : null;
      this.result = name ? [{ name, id: hit ? hit.id : null }] : [];
    }
    return this.result;
  }
}

function isSpotify(app) {
  return /spotify/i.test(String(app || ''));
}

// What a click on artist `i` opens, from main's own copy of the media state.
function artistTarget(state, i) {
  if (!state || !isSpotify(state.app) || !Array.isArray(state.artists) || !Number.isInteger(i)) return null;
  const a = state.artists[i];
  if (!a || !a.name) return null;
  return SPOTIFY_ID.test(a.id || '') ? 'spotify:artist:' + a.id : 'spotify:search:' + encodeURIComponent(a.name);
}

module.exports = { normalize, ArtistIndex, ArtistResolver, isSpotify, artistTarget, SPOTIFY_ID };
