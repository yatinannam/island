// Builds media/artists.tsv: artist name -> Spotify artist ID, from MusicBrainz's
// artist dump (names, aliases and URL relationships are CC0). Run before each
// release (`bun run artists`, also part of `bun run dist`). The installed app only
// reads the file; it never asks MusicBrainz anything.
//
// The dump (about 2 GB, `mbdump/artist` about 18 GB of JSON lines) is cached in
// %LOCALAPPDATA%\island-build\musicbrainz\<dump>\, outside the repo (OneDrive).
// Nothing is rebuilt while MusicBrainz's newest dump is the one already built.
// `--max-age-days <n>` (used by `bun run dist`): keep a list built in the last n
// days without asking MusicBrainz at all.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { normalize } = require('../media/artists');

const BASE = 'https://data.metabrainz.org/pub/musicbrainz/data/json-dumps/';
const OUT = path.join(__dirname, '..', 'media', 'artists.tsv');
const META = path.join(__dirname, '..', 'media', 'artists-meta.json');
const CACHE = path.join(process.env.LOCALAPPDATA || os.homedir(), 'island-build', 'musicbrainz');
const SPOTIFY_ARTIST = /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?artist\/([0-9A-Za-z]{22})(?:[/?#]|$)/;
// Bump when normalize() or the table rules change, so an existing list is rebuilt.
const FORMAT = 2;

// Spotify artist IDs of a record, from relationships that have not ended, in order.
function spotifyIds(record) {
  const ids = [];
  for (const r of record.relations || []) {
    if (r.ended || !r.url || typeof r.url.resource !== 'string') continue;
    const m = SPOTIFY_ARTIST.exec(r.url.resource);
    if (m && !ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

// Lookup keys: the name, and aliases except legal names (Spotify never shows those).
function recordKeys(record) {
  const name = normalize(record.name);
  const primary = name ? [name] : [];
  const alias = [];
  for (const a of record.aliases || []) {
    if (!a || a.type === 'Legal name') continue;
    const k = normalize(a.name);
    if (k && k !== name && !alias.includes(k)) alias.push(k);
  }
  return { primary, alias };
}

function note(map, key, id) {
  const v = map.get(key);
  if (v === undefined) map.set(key, id);
  else if (v !== id) map.set(key, '*');
}

// A name that is one artist's own name wins over other artists' aliases; a name
// several artists share is marked `*` (the island then opens a search). So is an
// artist with several Spotify profiles (2.9%, e.g. Beyoncé): MusicBrainz doesn't
// say which is the main one, and Spotify's search puts it first.
class TableBuilder {
  constructor() {
    this.primary = new Map();
    this.alias = new Map();
    this.artists = 0;
    this.ambiguous = 0;
  }

  add(record) {
    const ids = spotifyIds(record);
    if (!ids.length) return;
    this.artists++;
    const id = ids.length === 1 ? ids[0] : '*';
    const { primary, alias } = recordKeys(record);
    for (const k of primary) note(this.primary, k, id);
    for (const k of alias) note(this.alias, k, id);
  }

  lines() {
    const rows = [];
    for (const [k, v] of this.primary) rows.push([Buffer.from(k), k, v]);
    for (const [k, v] of this.alias) if (!this.primary.has(k)) rows.push([Buffer.from(k), k, v]);
    rows.sort((a, b) => Buffer.compare(a[0], b[0]));
    this.ambiguous = rows.filter((r) => r[2] === '*').length;
    return rows.map((r) => r[1] + '\t' + r[2]);
  }
}

// ---- build ---------------------------------------------------------------------

const UA = `island-build/${require('../package.json').version} ( https://github.com/yatinannam/island )`;

async function get(url, headers = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res;
}

const mb = (n) => (n / 1048576).toFixed(1) + ' MB';

// Downloads to <file>.part (resuming a partial one), checks SHA-256, renames.
async function download(url, file, sha256) {
  const part = file + '.part';
  const hash = crypto.createHash('sha256');
  let have = 0;
  if (fs.existsSync(part)) {
    await pipeline(fs.createReadStream(part), new Transform({
      transform(c, _e, cb) { hash.update(c); have += c.length; cb(); },
    }));
  }
  const res = await fetch(url, { headers: { 'User-Agent': UA, ...(have ? { Range: `bytes=${have}-` } : {}) } });
  if (have && res.status === 416) {
    await res.body?.cancel(); // the .part file is already complete
  } else {
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    if (have && res.status !== 206) throw new Error('server ignored the resume request; delete ' + part);
    const total = have + Number(res.headers.get('content-length') || 0);
    let got = have, shown = 0;
    await pipeline(Readable.fromWeb(res.body), new Transform({
      transform(c, _e, cb) {
        hash.update(c);
        got += c.length;
        if (got - shown > 100 * 1048576) { shown = got; process.stdout.write(`  ${mb(got)} of ${mb(total)}\n`); }
        cb(null, c);
      },
    }), fs.createWriteStream(part, { flags: have ? 'a' : 'w' }));
  }
  const digest = hash.digest('hex');
  if (digest !== sha256) {
    fs.rmSync(part, { force: true });
    throw new Error(`SHA-256 mismatch for ${url}: ${digest}, expected ${sha256}`);
  }
  fs.renameSync(part, file);
}

async function parse(file, builder) {
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const child = spawn(tar, ['-xOf', file, 'mbdump/artist'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  const done = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  done.catch(() => {}); // awaited below; an early spawn error must not go unhandled meanwhile
  let n = 0;
  try {
    for await (const line of readline.createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (++n % 500000 === 0) process.stdout.write(`  ${n} artists read\n`);
      if (!line.includes('open.spotify.com/')) continue;
      try { builder.add(JSON.parse(line)); } catch { /* a broken line is skipped */ }
    }
  } finally {
    if (child.exitCode === null) child.kill();
  }
  const code = await done;
  if (code !== 0) throw new Error(`tar exited with ${code}: ${err.trim()}`);
  return n;
}

async function main() {
  const t0 = Date.now();
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(META, 'utf8')); } catch {}
  const current = meta && meta.format === FORMAT && fs.existsSync(OUT);
  const ageArg = process.argv.indexOf('--max-age-days');
  const maxAge = ageArg > 0 ? Number(process.argv[ageArg + 1]) : NaN;
  if (current && maxAge >= 0 && Date.now() - Date.parse(meta.built) < maxAge * 86400000) {
    console.log(`artists: keeping the list from ${meta.built.slice(0, 10)} (MusicBrainz dump ${meta.dump}, ${meta.keys} names)`);
    return;
  }
  const dump = (await (await get(BASE + 'LATEST')).text()).trim();
  if (!/^\d{8}-\d{6}$/.test(dump)) throw new Error('unexpected LATEST: ' + dump);
  if (current && meta.dump === dump) {
    console.log(`artists: list is up to date (MusicBrainz dump ${dump}, ${meta.keys} names)`);
    return;
  }

  const dir = path.join(CACHE, dump);
  const file = path.join(dir, 'artist.tar.xz');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    const sums = await (await get(BASE + dump + '/SHA256SUMS')).text();
    const line = sums.split('\n').find((l) => /[ *]artist\.tar\.xz\s*$/.test(l));
    if (!line) throw new Error('artist.tar.xz missing from SHA256SUMS');
    console.log(`artists: downloading MusicBrainz dump ${dump} (about 2 GB) to ${dir}`);
    // The server drops long downloads now and then; each retry resumes the .part file.
    for (let attempt = 1; ; attempt++) {
      try {
        await download(BASE + dump + '/artist.tar.xz', file, line.split(/\s+/)[0].toLowerCase());
        break;
      } catch (e) {
        if (attempt >= 8 || /SHA-256 mismatch|resume request/.test(e.message)) throw e;
        console.log(`  interrupted (${e.message}), resuming (${attempt}/7)`);
        await new Promise((r) => setTimeout(r, 5000 * attempt));
      }
    }
    for (const old of fs.readdirSync(CACHE)) {
      if (old !== dump) fs.rmSync(path.join(CACHE, old), { recursive: true, force: true });
    }
  }

  console.log('artists: reading the dump');
  const builder = new TableBuilder();
  const read = await parse(file, builder);
  const lines = builder.lines();
  fs.writeFileSync(OUT + '.tmp', lines.join('\n') + '\n');
  fs.renameSync(OUT + '.tmp', OUT);
  meta = {
    format: FORMAT, dump, built: new Date().toISOString(),
    artists: builder.artists, keys: lines.length, ambiguous: builder.ambiguous,
  };
  fs.writeFileSync(META, JSON.stringify(meta, null, 2) + '\n');
  const size = fs.statSync(OUT).size;
  console.log(`artists: ${read} artists read, ${builder.artists} with Spotify, ${lines.length} names `
    + `(${builder.ambiguous} shared, ${(100 * builder.ambiguous / lines.length).toFixed(2)}%), `
    + `${mb(size)}, ${Math.round((Date.now() - t0) / 1000)} s`);
}

if (require.main === module) {
  main().catch((e) => {
    if (fs.existsSync(OUT)) {
      console.warn('artists: could not refresh the list, keeping the old one:', e.message);
    } else {
      console.error('artists: no list built:', e.message);
      process.exitCode = 1;
    }
  });
}

module.exports = { spotifyIds, recordKeys, TableBuilder };
