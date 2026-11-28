// Artist names -> Spotify artist IDs, from the list scripts/build-artists.js builds
// out of MusicBrainz data (media/artists.tsv; resources/artists.tsv when packaged).
// Lines are `key\tid`, sorted by the key's UTF-8 bytes; key = normalize(name),
// id `*` = a name several artists share. The file is read in small pieces: only
// the offset of every 64th line stays in memory (about 45 KB for the full list).
const fs = require('fs');

const SPOTIFY_ID = /^[0-9A-Za-z]{22}$/;
const MAX_JOIN = 4; // "A, B, C, D" may be one artist's name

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

class ArtistIndex {
  constructor(file, { step = 64 } = {}) {
    this.file = file;
    this.step = step;
    this.marks = null; // Uint32Array of line start offsets, every `step` lines
    this.size = 0;
  }

  // False when the list is missing or empty (links then use Spotify's search).
  get available() {
    this.load();
    return this.marks.length > 0;
  }

  load() {
    if (this.marks) return;
    const marks = [];
    let fd = null;
    try {
      fd = fs.openSync(this.file, 'r');
      this.size = fs.fstatSync(fd).size;
      if (this.size > 0) marks.push(0);
      const buf = Buffer.allocUnsafe(1 << 20);
      let pos = 0, line = 0;
      while (pos < this.size) {
        const n = fs.readSync(fd, buf, 0, buf.length, pos);
        if (n <= 0) break;
        const chunk = buf.subarray(0, n);
        for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, i + 1)) {
          line++;
          const next = pos + i + 1;
          if (line % this.step === 0 && next < this.size) marks.push(next);
        }
        pos += n;
      }
    } catch {
      marks.length = 0;
      this.size = 0;
    } finally {
      if (fd !== null) try { fs.closeSync(fd); } catch {}
    }
    this.marks = Uint32Array.from(marks);
  }

  // { id } for a known name (id null when several artists share it), or null.
  find(name) {
    const key = Buffer.from(normalize(name), 'utf8');
    if (!key.length) return null;
    this.load();
    const m = this.marks;
    if (!m.length) return null;
    let fd = null;
    try {
      fd = fs.openSync(this.file, 'r');
      // The last mark whose line's key is <= key; the name can only be in its block.
      let lo = 0, hi = m.length - 1, at = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (Buffer.compare(keyAt(fd, m[mid], this.size), key) <= 0) { at = mid; lo = mid + 1; } else hi = mid - 1;
      }
      if (at < 0) return null;
      const end = at + 1 < m.length ? m[at + 1] : this.size;
      const block = Buffer.allocUnsafe(end - m[at]);
      const got = fs.readSync(fd, block, 0, block.length, m[at]);
      return scan(block.subarray(0, got), key);
    } catch {
      return null;
    } finally {
      if (fd !== null) try { fs.closeSync(fd); } catch {}
    }
  }
}

// The key of the line starting at `pos`.
function keyAt(fd, pos, size) {
  for (let len = 256; ; len *= 2) {
    const buf = Buffer.allocUnsafe(Math.min(len, size - pos));
    const n = fs.readSync(fd, buf, 0, buf.length, pos);
    const tab = buf.indexOf(9);
    const nl = buf.indexOf(10);
    if (tab !== -1 && (nl === -1 || tab < nl)) return buf.subarray(0, tab);
    if (nl !== -1 || pos + n >= size) return buf.subarray(0, nl === -1 ? n : nl); // malformed line: whole line
  }
}

function scan(block, key) {
  for (let s = 0; s < block.length;) {
    let e = block.indexOf(10, s);
    if (e === -1) e = block.length;
    const tab = block.indexOf(9, s);
    if (tab !== -1 && tab < e) {
      const c = Buffer.compare(block.subarray(s, tab), key);
      if (c === 0) {
        const id = block.toString('utf8', tab + 1, e).trim();
        return { id: SPOTIFY_ID.test(id) ? id : null };
      }
      if (c > 0) return null;
    }
    s = e + 1;
  }
  return null;
}

// "Karan Aujla, Ikky" -> two artists. Neighbors are joined when the joined name is
// known, so "Tyler, The Creator, Kali Uchis" also gives two.
function splitArtists(text, find) {
  const parts = String(text == null ? '' : text).split(', ');
  const out = [];
  for (let i = 0; i < parts.length;) {
    let took = 1, hit = null;
    for (let n = Math.min(MAX_JOIN, parts.length - i); n >= 1; n--) {
      const r = find(parts.slice(i, i + n).join(', '));
      if (r) { took = n; hit = r; break; }
    }
    const name = parts.slice(i, i + took).join(', ').trim();
    if (name) out.push({ name, id: hit ? hit.id : null });
    i += took;
  }
  return out;
}

// Media state arrives every few seconds for the same song: resolve once per artist text.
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
      this.result = splitArtists(t, (n) => this.index.find(n));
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

module.exports = { normalize, ArtistIndex, splitArtists, ArtistResolver, isSpotify, artistTarget, SPOTIFY_ID };
