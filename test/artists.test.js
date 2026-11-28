// media/artists.js: artist name -> Spotify ID lookup over the sorted list file.
const { test, before } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  normalize, ArtistIndex, splitArtists, ArtistResolver, isSpotify, artistTarget,
} = require('../media/artists');

const KARAN = '6DARBhWbfcS9E4yJzcliqQ';
const TYLER = '4V8LLVI7PbaPR0K2TGSxFF';
const AB = '0123456789abcdefghijAB';
const ZZ = 'ZZZZZZZZZZZZZZZZZZZZZZ';
const E = 'eeeeeeeeeeeeeeeeeeeeee';

let dir, small, big, empty;
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-artists-'));
  // Sorted by UTF-8 bytes; no trailing newline after the last line.
  small = path.join(dir, 'small.tsv');
  fs.writeFileSync(small, [
    'ab\t' + AB, 'karan aujla\t' + KARAN, 'shared\t*', 'tyler, the creator\t' + TYLER, 'zz\t' + ZZ, 'é\t' + E,
  ].join('\n'));
  // Many lines, so the sampled index has many marks.
  big = path.join(dir, 'big.tsv');
  const lines = [];
  for (let i = 0; i < 1000; i++) lines.push('k' + String(i).padStart(4, '0') + '\t' + String(i).padStart(22, '0'));
  fs.writeFileSync(big, lines.join('\n') + '\n');
  empty = path.join(dir, 'empty.tsv');
  fs.writeFileSync(empty, '');
});

test('normalize', () => {
  assert.strictEqual(normalize('  Karan   Aujla '), 'karan aujla');
  assert.strictEqual(normalize('Tyler, The Creator'), 'tyler, the creator');
  assert.strictEqual(normalize('Guns N’ Roses'), "guns n' roses");
  assert.strictEqual(normalize('ＡＢ\tC'), 'ab c');
  assert.strictEqual(normalize(null), '');
});

for (const step of [64, 2]) {
  test(`ArtistIndex finds first, middle, last and multibyte keys (step ${step})`, () => {
    const ix = new ArtistIndex(small, { step });
    assert.deepStrictEqual(ix.find('AB'), { id: AB });
    assert.deepStrictEqual(ix.find('Karan Aujla'), { id: KARAN });
    assert.deepStrictEqual(ix.find('Tyler, The Creator'), { id: TYLER });
    assert.deepStrictEqual(ix.find('zz'), { id: ZZ });
    assert.deepStrictEqual(ix.find('É'), { id: E });
  });

  test(`ArtistIndex: unknown names give null (step ${step})`, () => {
    const ix = new ArtistIndex(small, { step });
    for (const n of ['a', 'm', 'karan', '~', 'ëë', '', '   ']) assert.strictEqual(ix.find(n), null, n);
  });
}

test('ArtistIndex: a shared name is known but has no id', () => {
  assert.deepStrictEqual(new ArtistIndex(small).find('Shared'), { id: null });
});

test('ArtistIndex: every key of a long file is found, and gaps are not', () => {
  for (const step of [64, 7, 1]) {
    const ix = new ArtistIndex(big, { step });
    for (const i of [0, 1, 63, 64, 65, 500, 998, 999]) {
      assert.deepStrictEqual(ix.find('k' + String(i).padStart(4, '0')), { id: String(i).padStart(22, '0') }, `${step}/${i}`);
    }
    for (const n of ['k', 'k00000', 'k0500a', 'k1000', 'j9999']) assert.strictEqual(ix.find(n), null, `${step}/${n}`);
  }
});

test('ArtistIndex: a missing or empty file gives null and does not throw', () => {
  assert.strictEqual(new ArtistIndex(path.join(dir, 'nope.tsv')).find('Karan Aujla'), null);
  assert.strictEqual(new ArtistIndex(empty).find('Karan Aujla'), null);
});

test('splitArtists', () => {
  const ix = new ArtistIndex(small);
  const find = (n) => ix.find(n);
  assert.deepStrictEqual(splitArtists('Karan Aujla, Ikky', find), [{ name: 'Karan Aujla', id: KARAN }, { name: 'Ikky', id: null }]);
  assert.deepStrictEqual(splitArtists('Tyler, The Creator, Kali Uchis', find),
    [{ name: 'Tyler, The Creator', id: TYLER }, { name: 'Kali Uchis', id: null }]);
  assert.deepStrictEqual(splitArtists('Kali Uchis, Tyler, The Creator', find),
    [{ name: 'Kali Uchis', id: null }, { name: 'Tyler, The Creator', id: TYLER }]);
  assert.deepStrictEqual(splitArtists('A & B', find), [{ name: 'A & B', id: null }]);
  assert.deepStrictEqual(splitArtists('Shared', find), [{ name: 'Shared', id: null }]);
  assert.deepStrictEqual(splitArtists('', find), []);
  assert.deepStrictEqual(splitArtists(undefined, find), []);
});

test('ArtistResolver resolves each artist string once', () => {
  let calls = 0;
  const r = new ArtistResolver({ find: () => { calls++; return null; } });
  const a = r.resolve('X, Y');
  const after = calls;
  assert.ok(after > 0);
  assert.strictEqual(r.resolve('X, Y'), a);
  r.resolve('X, Y');
  assert.strictEqual(calls, after);
  r.resolve('Z');
  assert.ok(calls > after);
});

test('isSpotify', () => {
  assert.ok(isSpotify('SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify'));
  assert.ok(isSpotify('Spotify.exe'));
  assert.ok(!isSpotify('Chrome'));
  assert.ok(!isSpotify(undefined));
});

test('artistTarget', () => {
  const s = {
    app: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify',
    artists: [{ name: 'Karan Aujla', id: KARAN }, { name: 'AC/DC #1?', id: null }],
  };
  assert.strictEqual(artistTarget(s, 0), 'spotify:artist:' + KARAN);
  assert.strictEqual(artistTarget(s, 1), 'spotify:search:AC%2FDC%20%231%3F');
  assert.strictEqual(artistTarget(s, 2), null);
  assert.strictEqual(artistTarget(s, -1), null);
  assert.strictEqual(artistTarget(s, 0.5), null);
  assert.strictEqual(artistTarget({ ...s, app: 'Chrome' }, 0), null);
  assert.strictEqual(artistTarget({ ...s, artists: [{ name: 'x', id: 'bad"id' }] }, 0), 'spotify:search:x');
  assert.strictEqual(artistTarget({ app: s.app }, 0), null);
  assert.strictEqual(artistTarget(null, 0), null);
});
