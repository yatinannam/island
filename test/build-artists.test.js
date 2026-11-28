// scripts/build-artists.js: MusicBrainz artist records -> the sorted name -> Spotify ID list.
const { test } = require('node:test');
const assert = require('node:assert');
const { spotifyIds, recordKeys, TableBuilder } = require('../scripts/build-artists');

const sp = (id, ended = false, prefix = 'https://open.spotify.com/artist/') =>
  ({ type: 'free streaming', ended, url: { resource: prefix + id } });
const id = (c) => c.repeat(22);
const artist = (name, rels, aliases = []) => ({ name, relations: rels, aliases });

test('spotifyIds keeps open Spotify artist links in order', () => {
  const r = artist('X', [
    sp(id('a'), true),
    { type: 'official homepage', ended: false, url: { resource: 'https://example.com' } },
    sp(id('b')),
    sp(id('c') + '?si=123'),
    sp(id('d'), false, 'https://open.spotify.com/album/'),
    sp('short'),
    sp(id('b')),
    { type: 'free streaming', ended: false },
  ]);
  assert.deepStrictEqual(spotifyIds(r), [id('b'), id('c')]);
  assert.deepStrictEqual(spotifyIds({ name: 'Y' }), []);
});

test('recordKeys: normalized name, aliases without legal names or duplicates', () => {
  const r = artist('Betty  Hutton', [], [
    { name: 'Betty Darling', type: 'Artist name' },
    { name: 'Bettty Hutton', type: null },
    { name: 'Elizabeth June Thornburg', type: 'Legal name' },
    { name: 'betty hutton', type: 'Search hint' },
    { name: 'BETTY DARLING', type: null },
    { name: '  ', type: null },
  ]);
  assert.deepStrictEqual(recordKeys(r), { primary: ['betty hutton'], alias: ['betty darling', 'bettty hutton'] });
});

test('TableBuilder rules', () => {
  const b = new TableBuilder();
  b.add(artist('Same', [sp(id('A'))]));
  b.add(artist('Same', [sp(id('B'))]));
  b.add(artist('Solo', [sp(id('C'))]));
  b.add(artist('Other', [sp(id('D'))], [{ name: 'Solo', type: 'Artist name' }]));
  b.add(artist('E', [sp(id('E'))], [{ name: 'Nick', type: null }]));
  b.add(artist('F', [sp(id('F'))], [{ name: 'Nick', type: null }]));
  b.add(artist('Dup', [sp(id('G'))]));
  b.add(artist('Dup', [sp(id('G'))]));
  b.add(artist('Gone', [sp(id('H'), true)]));
  b.add(artist('Two Profiles', [sp(id('I')), sp(id('J'))]));
  b.add(artist('One Left', [sp(id('K'), true), sp(id('L'))]));
  assert.strictEqual(b.artists, 10);
  const lines = b.lines();
  assert.ok(lines.includes('same\t*'));
  assert.ok(lines.includes('solo\t' + id('C')));
  assert.ok(lines.includes('other\t' + id('D')));
  assert.ok(lines.includes('nick\t*'));
  assert.ok(lines.includes('dup\t' + id('G')));
  assert.ok(!lines.some((l) => l.startsWith('gone\t')));
  assert.ok(lines.includes('two profiles\t*'));
  assert.ok(lines.includes('one left\t' + id('L')));
});

test('TableBuilder sorts by UTF-8 bytes', () => {
  const b = new TableBuilder();
  for (const [n, c] of [['b', 'b'], ['a', 'a'], ['é', 'e'], ['z', 'z']]) b.add(artist(n, [sp(id(c))]));
  assert.deepStrictEqual(b.lines().map((l) => l.split('\t')[0]), ['a', 'b', 'z', 'é']);
  assert.strictEqual(b.ambiguous, 0);
});
