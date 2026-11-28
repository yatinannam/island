# Song and Artist Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clicking the song name on the Music page brings the playing app forward; clicking an artist name opens that artist in Spotify, on the profile when a shipped MusicBrainz list knows the artist, otherwise on Spotify's search.

**Architecture:** A build script turns MusicBrainz's CC0 artist dump into a sorted `name -> Spotify ID` TSV that ships in `resources/`. At runtime main resolves the current Spotify song's artists against that file (binary search, no network) and sends them with the media state; the island page renders the title and each artist as their own link spans; clicks go to main, which runs `islandctl activate <app id>` or opens a `spotify:` URI.

**Tech Stack:** Electron 45, Node built-ins only (no new dependencies), C# 5 for `islandctl.exe` (compiled at runtime by `activity/helper.js`), Windows `tar.exe` (bsdtar with liblzma), `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-28-song-artist-links-design.md`

> **As built (0.6.0, 2026-11-28).** Done and shipped. It differs from this plan in these places; the spec and `docs/ARCHITECTURE.md` describe what shipped:
> - **No `splitArtists`.** Spotify gives Windows only a song's first artist, so the whole artist text is one name.
> - **No sampled index.** `ArtistIndex` binary-searches the file by byte offset and keeps nothing in memory; the `step` option is gone.
> - **Artists with several Spotify profiles** are `*` (search), not their first profile. The list is format 2.
> - **The build script** retries and resumes dropped downloads, and `bun run dist` keeps a list younger than 30 days (`--max-age-days 30`).
> - **`Ctl.activate`** has a 5 s timeout.

## Global Constraints

- bun is the package manager and script runner; do not use npm. No new dependencies.
- `activity/islandctl.cs` is C# 5: no `$""`, no `?.`, no expression-bodied members.
- The installed app makes no new network requests. Only `scripts/build-artists.js` (run at release time) downloads anything.
- No song or artist names in `island.log` (`diag.write`) or in the dev log lines added here.
- The 2 GB dump is cached in `%LOCALAPPDATA%\island-build\musicbrainz\<dump>\`, never inside the repo (the repo is in OneDrive).
- Never round-trip source files through PowerShell `Get-Content`/`Set-Content`; use the Edit/Write tools.
- Before running the dev copy: `"%LOCALAPPDATA%\Programs\island\island.exe" --quit` (shared single-instance lock and `%APPDATA%\island`).
- Do not move Yatin's mouse or type on his keyboard; drive the dev island over CDP (`--remote-debugging-port=9333`).
- Small commits straight to `main`; use `git commit -F <file>` when the message has quotes; end messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Exact values: Spotify ID regex `^[0-9A-Za-z]{22}$`; artist split separator `", "`, joining at most 4 neighbors; ambiguous marker `*`; excluded alias type `Legal name`; Spotify app test `/spotify/i` on the app id.

## Review Focus

1. Media state events arrive every few seconds with the same song: the artist list must be resolved once per artist string, not per event (test in Task 1: `ArtistResolver` cache).
2. The list file is missing (a dev checkout without `bun run artists`) or empty: artist links still work through search and nothing throws (test in Task 1: missing and empty file).
3. Names with URI-special characters (`AC/DC`, `Sigur Rós`, `?`, `#`, `&`): the search URI is percent-encoded (test in Task 1: `artistTarget`).
4. A click races a song change, so the renderer sends an index that no longer exists, or the player is no longer Spotify: main ignores it (test in Task 1: `artistTarget` out of range / non-Spotify).
5. Titles and artist names containing `<`, `&` or quotes render as text, never HTML (Task 5 builds the spans with `textContent`; checked in Task 6 step 4).

---

### Task 1: Artist lookup module

**Files:**
- Create: `media/artists.js`
- Test: `test/artists.test.js`

**Interfaces:**
- Produces:
  - `normalize(name: string) -> string`
  - `class ArtistIndex { constructor(file: string); find(name: string) -> { id: string|null } | null }` (`null` = unknown name; `{ id: null }` = known but ambiguous)
  - `splitArtists(text: string, find: (name) -> {id}|null) -> Array<{ name: string, id: string|null }>`
  - `class ArtistResolver { constructor(index: { find }); resolve(text: string) -> Array<{ name, id }> }`
  - `isSpotify(app: string|undefined) -> boolean`
  - `artistTarget(state: object|null, i: number) -> string|null`
  - `SPOTIFY_ID = /^[0-9A-Za-z]{22}$/`

- [ ] **Step 1: Write the failing tests** in `test/artists.test.js` (write fixture TSVs into `fs.mkdtempSync(os.tmpdir())`):

```js
test('normalize', () => {
  assert.equal(normalize('  Karan   Aujla '), 'karan aujla');
  assert.equal(normalize('Tyler, The Creator'), 'tyler, the creator');
  assert.equal(normalize('Guns N’ Roses'), "guns n' roses");
  assert.equal(normalize('ＡＢ\tC'), 'ab c');
});
// fixture lines, sorted by UTF-8 bytes: 'ab\t' + 22-char id, 'karan aujla\t6DARBhWbfcS9E4yJzcliqQ',
// 'shared\t*', 'tyler, the creator\t4V8LLVI7PbaPR0K2TGSxFF', 'zz\t<id>', 'é\t<id>' (no trailing newline)
test('ArtistIndex finds first, middle, last and multibyte keys', ...);   // find('AB'), find('Karan Aujla'), find('é'), find('zz') -> { id }
test('ArtistIndex: unknown names -> null', ...);                        // 'a', 'm', '~', 'ëë' -> null
test('ArtistIndex: ambiguous -> { id: null }', ...);                    // find('Shared') deepEqual { id: null }
test('ArtistIndex: missing or empty file -> null, no throw', ...);
test('splitArtists', () => {
  // with the fixture index:
  // 'Karan Aujla, Ikky'               -> [{ name: 'Karan Aujla', id: '6DARBhWbfcS9E4yJzcliqQ' }, { name: 'Ikky', id: null }]
  // 'Tyler, The Creator, Kali Uchis'  -> [{ name: 'Tyler, The Creator', id: '4V8LLVI7PbaPR0K2TGSxFF' }, { name: 'Kali Uchis', id: null }]
  // 'A & B'                           -> [{ name: 'A & B', id: null }]
  // ''                                -> []
});
test('ArtistResolver resolves each artist string once', ...);           // fake index counting find() calls; resolve same text 3x -> calls unchanged after the first
test('artistTarget', () => {
  const s = { app: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify', artists: [{ name: 'Karan Aujla', id: '6DARBhWbfcS9E4yJzcliqQ' }, { name: 'AC/DC #1?', id: null }] };
  assert.equal(artistTarget(s, 0), 'spotify:artist:6DARBhWbfcS9E4yJzcliqQ');
  assert.equal(artistTarget(s, 1), 'spotify:search:AC%2FDC%20%231%3F');
  assert.equal(artistTarget(s, 2), null);
  assert.equal(artistTarget({ ...s, app: 'Chrome' }, 0), null);
  assert.equal(artistTarget({ ...s, artists: [{ name: 'x', id: 'bad"id' }] }, 0), 'spotify:search:x');
  assert.equal(artistTarget(null, 0), null);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/artists.test.js`
Expected: FAIL, `Cannot find module '../media/artists'`.

- [ ] **Step 3: Implement `media/artists.js`**

`normalize`: NFKC, `toLowerCase()`, `[‘’ʼ]` -> `'`, `[“”]` -> `"`, `\s+` -> one space, trim.

`ArtistIndex`: on first `find`, read the file once in 1 MB chunks and keep only a `Uint32Array` of line start offsets (plus the file size); then binary search over line numbers, reading each probed line with `fs.readSync` and comparing `Buffer.from(normalize(name))` to the line's key bytes with `Buffer.compare`. Any I/O error (missing file) leaves an empty index. Value `*` -> `{ id: null }`.

`splitArtists`: split on `", "`; from each position take the longest run of up to 4 parts whose joined text `find` knows, else the single part; drop empty parts.

`ArtistResolver.resolve`: return the cached array when `text` equals the last text.

`artistTarget`: `null` unless `isSpotify(state.app)` and `state.artists[i]` exists; `spotify:artist:<id>` when `SPOTIFY_ID` matches, else `spotify:search:` + `encodeURIComponent(name)`.

- [ ] **Step 4: Run to verify they pass**

Run: `node --test test/artists.test.js`
Expected: all pass.

- [ ] **Step 5: Commit** `media/artists.js`, `test/artists.test.js` ("Artist lookup: name -> Spotify ID from a sorted list").

---

### Task 2: Build the artist list from MusicBrainz

**Files:**
- Create: `scripts/build-artists.js`
- Test: `test/build-artists.test.js`
- Modify: `package.json` (scripts, `build.extraResources`), `.gitignore`

**Interfaces:**
- Consumes: `normalize` from Task 1.
- Produces: `media/artists.tsv` (lines `key\tid|*`, sorted by UTF-8 bytes of key, `\n`-separated), `media/artists-meta.json` (`{ dump, built, artists, keys, ambiguous }`); exports `spotifyIds(record) -> string[]`, `recordKeys(record) -> { primary: string[], alias: string[] }`, `class TableBuilder { add(record); lines() -> string[] }`; `bun run artists`.

- [ ] **Step 1: Write the failing tests** in `test/build-artists.test.js`, records shaped like the dump (`name`, `aliases[{name,type}]`, `relations[{type:'free streaming', ended, url:{resource}}]`):

```js
const sp = (id, ended = false) => ({ type: 'free streaming', ended, url: { resource: 'https://open.spotify.com/artist/' + id } });
// spotifyIds: skips ended and non-Spotify URLs, keeps order, accepts a trailing ?si=... query
// recordKeys: primary ['betty hutton']; aliases exclude type 'Legal name', are normalized and deduped
test('TableBuilder rules', () => {
  // A 'Same' (id A) + B 'Same' (id B)                      -> 'same\t*'
  // C 'Solo' (id C) + D alias 'Solo' (id D)                -> 'solo\t<C>'   (primary wins)
  // E alias 'Nick' (id E) + F alias 'Nick' (id F)          -> 'nick\t*'
  // G 'Dup' (id G) twice                                   -> 'dup\t<G>'    (same id is no conflict)
  // H 'Gone' with only an ended Spotify relation          -> no line
  // keys 'b', 'a', 'é', 'z'                               -> order a, b, z, é
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/build-artists.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement the exported functions**, then the `main()` that runs only when the file is executed directly (`require.main === module`):
  1. GET `https://data.metabrainz.org/pub/musicbrainz/data/json-dumps/LATEST` -> dump name (e.g. `20261125-001001`), User-Agent `island-build/<package version> ( https://github.com/yatinannam/island )`.
  2. If `%LOCALAPPDATA%\island-build\musicbrainz\<dump>\artist.tar.xz` is missing: download `.../<dump>/artist.tar.xz` to `.part` while hashing SHA-256, compare with the `artist.tar.xz` line of `.../<dump>/SHA256SUMS`, rename. Delete older dump folders after success.
  3. Spawn `%SystemRoot%\System32\tar.exe -xOf <file> mbdump/artist`; read lines; skip lines without `open.spotify.com/artist/`; `JSON.parse` the rest into `TableBuilder`.
  4. Write `media/artists.tsv` and `media/artists-meta.json`; print artists, keys, ambiguous count and %, file size, seconds.
  5. Download or extraction failure: if `media/artists.tsv` exists, warn and exit 0; else exit 1.

- [ ] **Step 4: Run the tests**

Run: `node --test test/build-artists.test.js`
Expected: all pass.

- [ ] **Step 5: Wire it up.** `package.json` scripts: `"artists": "node scripts/build-artists.js"`; `dist` becomes `node scripts/build-helper.js && node scripts/make-icon.js && node scripts/build-artists.js && electron-builder --win nsis`. `build.extraResources` gains `{ "from": "media/artists.tsv", "to": "artists.tsv" }`. `.gitignore` gains `media/artists.tsv` and `media/artists-meta.json`.

- [ ] **Step 6: Real build** (2 GB download, tell Yatin before starting). Run in the background: `bun run artists`.
Expected: prints about 480k artists, a TSV of roughly 20-30 MB, ambiguous share printed. Then spot-check with a one-off `node -e` over `ArtistIndex`: Karan Aujla `6DARBhWbfcS9E4yJzcliqQ`, AP Dhillon `6LEG9Ld1aLImEFEVHdWNSB`, Seedhe Maut `2oBG74gAocPMFv6Ij9ykdo`, Prateek Kuhad `0tC995Rfn9k2l7nqgCZsV7`, Hanumankind `4nVa6XlBFlIkF6msW57PHp`, Ritviz `72beYOeW2sb2yfcS4JsRvb`, Shubh `5r3wPya2PpeTTsXsGhQU8O`, Taylor Swift `06HL4z0CvFAxyc27GXpf02`, Tyler, The Creator `4V8LLVI7PbaPR0K2TGSxFF`, Ikky `3nqS8jzqmsPKFJTp0BOIel`, plus 10 more of Yatin's choosing. Record misses and ambiguous hits in the commit message.

- [ ] **Step 7: Commit** script, test, `package.json`, `.gitignore` ("Build the artist list from the MusicBrainz dump").

---

### Task 3: `islandctl activate <app id>`

**Files:**
- Modify: `activity/islandctl.cs` (new command next to `focus`, P/Invokes in the Win32 section)
- Modify: `activity/helper.js` (`Ctl.activate`)
- Test: `test/islandctl.test.js`

**Interfaces:**
- Consumes: existing `static bool Focus(IntPtr h)`.
- Produces: `islandctl activate <aumid>` prints `ok` | `failed` | `launched` | `none`; `Ctl.activate(aumid: string) -> Promise<'ok'|'failed'|'launched'|'none'>` (`'none'` for an empty or > 256-char id without running the exe).

- [ ] **Step 1: Write the failing test**: `activate NoSuchVendor.NoSuchApp_0000000000000!App` -> `'none'`, and `Ctl.activate('')` -> `'none'`.

- [ ] **Step 2: Run to verify it fails**

Run: `node --test test/islandctl.test.js`
Expected: FAIL (empty output from the exe).

- [ ] **Step 3: Implement `static string Activate(string aumid)`**: `EnumWindows` (top-down z-order); a candidate is top-level, unowned, `IsWindowVisible || IsIconic`, not cloaked (`DwmGetWindowAttribute(DWMWA_CLOAKED = 14)` = 0), no `WS_EX_TOOLWINDOW`, non-empty title. It matches when any of these equals `aumid` (ordinal ignore case):
  1. the window's `PKEY_AppUserModel_ID` (`SHGetPropertyStoreForWindow`, `IPropertyStore` ComImport, fmtid `9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3` pid 5, PROPVARIANT `vt == 31` -> `Marshal.PtrToStringUni`, then `PropVariantClear`);
  2. the process's packaged id (`GetApplicationUserModelId` on `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)`);
  3. the exe file name (`QueryFullProcessImageName`) with or without `.exe`.
  First match -> `Focus(h) ? "ok" : "failed"`. No match and `aumid` contains `!` -> `IApplicationActivationManager` (CLSID `45BA127D-10A8-46EA-8AB7-56EA9078943C`, IID `2e941141-7f97-4756-ba1d-9decde894a3d`) `ActivateApplication(aumid, null, 0, out pid)` -> `"launched"`, on error `"none"`. Otherwise `"none"`.

- [ ] **Step 4: Run to verify it passes**

Run: `node --test test/islandctl.test.js`
Expected: all pass (the test rebuilds the exe).

- [ ] **Step 5: Manual check** (Spotify open, Yatin told first): from a scratch script run `activity/bin/islandctl.exe activate SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify` with Spotify behind another window, then minimized. Expected: `ok`, Spotify in front, restored. With a YouTube tab playing in Chrome: `activate Chrome` -> `ok`, Chrome window in front. Record what Chrome's SMTC app id actually is (from `ISLAND_DEBUG=1` media logs) and adjust nothing else unless it fails.

- [ ] **Step 6: Commit** ("islandctl activate: bring a media app's window forward").

---

### Task 4: Main process wiring

**Files:**
- Modify: `main.js` (near `media.on('state', ...)` ~line 910 and the `media-cmd` handler ~line 759)
- Modify: `preload.js`

**Interfaces:**
- Consumes: `ArtistIndex`, `ArtistResolver`, `isSpotify`, `artistTarget` (Task 1); `Ctl.activate` (Task 3).
- Produces: media state objects carry `artists: Array<{ name, id }>` when the app is Spotify (also in `snapshot`, which reads `media.state`); IPC `open-player` (no payload) and `open-artist` (index); preload `window.island.openPlayer()` and `window.island.openArtist(i: number)`.

- [ ] **Step 1: Implement.** List path: `process.env.ISLAND_ARTISTS`, else `path.join(process.resourcesPath, 'artists.tsv')` when packaged, else `media/artists.tsv` next to `main.js`. In `media.on('state')`, before `send`, set `s.artists = isSpotify(s.app) && !s.none ? resolver.resolve(s.artist || '') : undefined` on the same object `media.state` holds (check `media/helper.js` that it is the same object; if not, set it on `media.state` too). `open-player`: ignore unless `media.state.app`; `r = await ctl.activate(app)`; if `r` is `none` or `failed` and `isSpotify(app)`, `shell.openExternal('spotify:')`; `diag.write('open-player', r)`. `open-artist`: `t = artistTarget(media.state, Number(i))`; if `t`, `shell.openExternal(t)` and `diag.write('open-artist', t.startsWith('spotify:artist:') ? 'profile' : 'search')`. Log `artists list: <n> lines` or `artists list missing` once on first use with `log()`.

- [ ] **Step 2: Run the full suite**

Run: `bun run test`
Expected: all pass.

- [ ] **Step 3: Commit** ("Main: resolve Spotify artists, open player and artist on request").

---

### Task 5: Links on the Music page

**Files:**
- Modify: `island.html` (CSS after `.artist` ~line 118; `renderMedia()` ~line 849; click wiring near line 1041)

**Interfaces:**
- Consumes: `media.app`, `media.artists` (Task 4); `window.island.openPlayer()`, `window.island.openArtist(i)`.

- [ ] **Step 1: CSS** exactly as the spec's Look section, light theme included through the existing tokens:

```css
.lnk { cursor: pointer; text-decoration: underline transparent 1px; text-underline-offset: 2.5px; transition: text-decoration-color 120ms ease, color 120ms ease; }
.lnk:hover { text-decoration-color: currentColor; color: var(--label); }
.artist .lnk:hover { text-decoration-color: var(--label-2); }
.lnk:active { opacity: 0.65; }
```

- [ ] **Step 2: Render.** In `renderMedia()`, rebuild `#title` and `#artist` children only when `title|artist|app|artists` changed (keep a key string; rebuilding on every position update would drop the hover underline). Not idle and `media.app` set: `#title` holds one `span.lnk[data-link=player]` with `textContent` = title and `title="Open <app name>"` (`Spotify` when `isSpotify`, else the app id's part before `!` or `.exe`). `media.artists` non-empty: one `span.lnk[data-artist=i]` per artist with `title="Open <name> in Spotify"`, joined by `", "` text nodes. Otherwise both stay plain `textContent` as today. Never `innerHTML` with media text.

- [ ] **Step 3: Click.** One delegated `click` listener on `.meta`: `e.target.closest('.lnk')`; `data-link=player` -> `openPlayer()`, `data-artist` -> `openArtist(+i)`.

- [ ] **Step 4: Commit** ("Music page: song and artist names are links").

---

### Task 6: End-to-end on Yatin's machine

**Files:** none (scratch scripts only, in the session scratchpad)

- [ ] **Step 1:** Quit the installed island, start the dev copy with `ISLAND_DEBUG=1` and `--remote-debugging-port=9333`, ask Yatin to play a song with two artists in Spotify (e.g. MF Gabhru). Record the raw `artist` string from the media log line or over CDP (`window` state). Expected: `"Karan Aujla, Ikky"` style; if Spotify reports only one artist, note it in CLAUDE.md and the README line.
- [ ] **Step 2:** Over CDP open the island (`window.settings.action('pin')` in the settings page) and click `#title .lnk`, then each `#artist .lnk`. Expected: Spotify in front; artist profile pages open (`island.log` shows `open-player ok`, `open-artist profile`).
- [ ] **Step 3:** Restart with `ISLAND_ARTISTS=<scratch empty file>` and click an artist. Expected: Spotify search for the name (`open-artist search`). This also checks that `spotify:search:` still works.
- [ ] **Step 4:** Inject a fake state over CDP with title `<b>x</b> & "y"` and artists `[{ name: '<i>z</i>', id: null }]`. Expected: shown as literal text.
- [ ] **Step 5:** Hover a name with the real mouse only if Yatin offers; otherwise ask him to check the underline and tooltip himself. If the tooltip never shows in the island, remove the `title` attributes (and commit).
- [ ] **Step 6:** Spotify closed to the tray (if his Spotify setting allows): click the title. Expected: Spotify window shows (`launched` or the `spotify:` fallback).

---

### Task 7: Docs, version, installer

**Files:**
- Modify: `README.md` (Features "Music from any app", Privacy paragraph, credit line under License), `SECURITY.md` (table: artist list ships with the app, no runtime traffic), `docs/ARCHITECTURE.md` (Media bridge: artist list and lookup; IPC reference: `open-player`, `open-artist`; Repository layout), `CONTRIBUTING.md` (`bun run artists`, 2 GB, cache path, `ISLAND_ARTISTS`), `CLAUDE.md` (decisions: like/queue dropped and why, list approach, verified facts from Task 6), `package.json` (`version` 0.6.0)

- [ ] **Step 1:** Update the docs with what Task 2 and Task 6 measured (list size, key count, multi-artist format). README text: no Apple or Spotify marks beyond the plain name "Spotify".
- [ ] **Step 2:** `bun run dist`. Expected: `dist\island-setup-0.6.0.exe`; report its size against 0.5.1's 121,257,404 bytes.
- [ ] **Step 3:** With Yatin's OK, install (`dist\island-setup-0.6.0.exe /S`), check the installed app opens a profile from a real click he makes.
- [ ] **Step 4: Commit** docs and version ("Release 0.6.0"). Publishing the GitHub release waits for Yatin.
