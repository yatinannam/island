# Song and artist links on the Music page: design

2026-11-28. Approved approach and rules: Yatin. Calls marked *(my call)* are Claude's and open to correction. Mockup: https://claude.ai/artifact/Uv3vSRd5zjttmXfw4r2njB (the artist click there still shows the earlier search-only behavior).

## Why

On the Claude Code page, clicking a session jumps to its terminal. Yatin wants the same for music: click the song name and land in Spotify; click an artist's name and land on that artist's profile. He asked that only the names be clickable, not the whole row, "so it stays clean". It must work for every user of the app, not only for him.

## Dropped on the way (keep dropped)

- **Like button and Up next.** Both need Spotify's Web API with a user login. Since February 2026 a Development Mode app needs a Premium owner and allows at most 5 allowlisted Spotify accounts; skip-to-song also needs Premium. Yatin has Premium, but other users may not, so both were dropped.
- **Live lookup of artist IDs** (MusicBrainz or Wikidata per hover): names leave the PC, MusicBrainz rate-limits (503s, 5-25 s with retries in a test), Wikidata found 3 of 6 test artists and blocked after 6 requests.
- **Spotify Web API with an app-only key** (Client Credentials): the secret would sit in the public repo; Spotify is also moving away from that flow for metadata.

## Goals

- Song name: click brings the playing app's window to the front (restored if minimized). Any player Windows reports.
- Artist name: click opens Spotify on that artist's profile when the artist is in a list shipped with the app; otherwise Spotify's search for the name. Spotify only.
- ~~Several artists: each name is its own link.~~ Spotify gives Windows only the first artist (see Must check), so there is one artist link.
- Works for every user: no account, no developer app, no internet at runtime.

## Non-goals

- Artist links for other players (YouTube, Apple Music, browsers playing open.spotify.com): the artist line stays plain text.
- Opening the browser tab that plays (only its window).
- Album links, track links, like, queue.

## Anti-goals

- New icons or buttons on the Music page. Names look as today until hovered.
- The whole title row as one click target. Only the text of a name is clickable; artwork, empty space and the equalizer are not.
- Any new network traffic from the installed app.
- Artist or song names in `island.log` (README promises the log holds no titles).

## Approaches (artist link)

1. **Spotify search only** (`spotify:search:<name>`): no data, no network; lands on the results page, the artist is the top result, one more click to the profile.
2. **Live lookup** per artist (MusicBrainz): exact profile; names leave the PC, rate limits, slow first clicks. Rejected (above).
3. **List shipped with the app** (picked by Yatin): a name -> Spotify artist ID table built from MusicBrainz's public-domain (CC0) data dump at release time. Instant, offline, private. Costs about 11 MB more per install and update (measured: the 0.6.0 installer is 10.9 MB bigger than 0.5.1's), goes stale between releases, misses artists MusicBrainz doesn't know. Misses and shared names fall back to approach 1.

## Data: the artist list

- **Source:** the MusicBrainz JSON dump `artist.tar.xz` (2 GB compressed, `mbdump/artist` 17.9 GB of JSON lines; new dumps about twice a week at `data.metabrainz.org/pub/musicbrainz/data/json-dumps/`, `LATEST` names the newest). Names, aliases and URL relationships are core data, CC0 (the dump's `COPYING`). 482,333 Spotify artist URLs exist in MusicBrainz (url search, 2026-11-28). In a test of 10 artists (Karan Aujla, Ikky, AP Dhillon, Seedhe Maut, Prateek Kuhad, Hanumankind, Ritviz, Shubh, Taylor Swift, Tyler, The Creator) all had the right Spotify ID.
- **Record format** (checked on the first 206 records): `name`, `aliases[] {name, type, locale, primary}`, `relations[] {type: "free streaming", url: {resource: "https://open.spotify.com/artist/<22 chars>"}, ended}`. An artist can have several Spotify URLs.
- **Keys:** the artist's `name` and its aliases except `Legal name` *(my call: legal names are never what Spotify shows; misspelling and search-hint aliases are harmless)*. Normalized: NFKC, lowercase, curly quotes to straight, whitespace collapsed and trimmed. The runtime uses the same function.
- **Value:** the artist's Spotify ID when exactly one Spotify URL has not `ended`. ~~First URL when several~~: changed after the real build. 13,625 artists (2.9%) have several Spotify profiles (Beyoncé, Sigur Rós, Hikaru Utada); MusicBrainz doesn't say which is the main one, and the first was a side profile for Beyoncé, so these are `*` and open a search, where Spotify puts the main profile first *(my call)*.
- **Conflicts:** a key that is a primary name of exactly one artist maps to that artist, even if it is another artist's alias. A key shared by several artists (as primary names, or only as aliases with no primary owner) is marked ambiguous and falls back to search. Same Spotify ID from duplicate entries is not a conflict.
- **File:** `media/artists.tsv`, lines `key\tid` (`id` = 22 chars, or `*` for ambiguous), sorted by the UTF-8 bytes of the key; `media/artists-meta.json` holds the dump name, build date and counts. Both gitignored, built by `scripts/build-artists.js`, shipped as `resources/artists.tsv` (`extraResources`). NSIS compresses it in the installer.
- **Build:** downloads `artist.tar.xz` into `%LOCALAPPDATA%\island-build\musicbrainz\<dump>\` (never inside the repo: it is in OneDrive), checks it against the dump's `SHA256SUMS`, reuses it while `LATEST` has not changed, streams `mbdump/artist` through Windows' `tar.exe` (bsdtar with liblzma, checked), parses only lines containing `open.spotify.com/artist/`. `bun run artists` runs it; `bun run dist` runs it too and fails if no list exists, warns and keeps the old list if the download fails.
- **Lookup at runtime:** binary search over the file by byte offset with small `fs.readSync` calls (about 25 reads of 512 bytes, 0.2 ms), no index and nothing kept in memory *(my call: keeps the always-running app's memory flat; lookups happen once per song change)*. A first version kept a sampled index and scanned the whole file once on the main thread (about 44 ms); the review replaced it.

## Behavior

- **Song name:** the title text is a link for any player that reported an app id. Click: main runs `islandctl activate <app id>`. It finds the app's top-level window, front-most first, by the window's AppUserModelID, the packaged process's AppUserModelID, or the exe name (`Spotify.exe`, `chrome.exe` for `Chrome`, `msedge.exe` for `MSEdge`), restores it if minimized and focuses it with the existing `Focus` code. No window found: a packaged app is activated through `IApplicationActivationManager`; for Spotify, main falls back to opening `spotify:`. Yatin's Spotify is the Store app, AUMID `SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify`; the classic installer reports `Spotify.exe`.
- **Artist names:** only when the playing app is Spotify (`/spotify/i` on the app id). Main resolves the artist text when the media state changes (cached per artist string), and sends `artists: [{ name, id }]` with the state. ~~Split on `", "`, joining neighbors greedily when the joined text is a known key.~~ Changed while building: Spotify gives Windows only the first artist (below), so the whole text is one name and is never split. Click sends the index; main uses its own copy of the state, opens `spotify:artist:<id>` (id must match `^[0-9A-Za-z]{22}$`) or `spotify:search:<encoded name>`.
- **Look:** names keep their current color and size. Hover: underline (1px, 2.5px offset) and full brightness; pointer cursor; a tooltip (`Open Spotify`, `Open <artist> in Spotify`). Title and artist are separate inline spans so long names keep their ellipsis.
- **The island stays open** after a click (the cursor is still on it); the app comes up behind it.
- **Log:** `open-player <app id> ok|failed|none`, `open-artist profile|search` (no names).

## Must check while building

- How Spotify writes several artists in Windows' media info. **Checked 2026-11-28:** only the first artist ("Lifestyle", credited in Spotify to "AP Dhillon, Shinda Kahlon", reports `artist: "AP Dhillon"`).
- That `spotify:artist:<id>` and `spotify:search:<name>` open the right view in today's Spotify and bring it forward. **Checked:** the profile opens; the search opens with the artist as the top result. `%20` shows as `+` in Spotify's search box (results are right); a raw space cuts the query at the space.
- The song name with Spotify behind other windows (`ok`), minimized (`ok`, restored) and hidden as in the tray (`launched` through `IApplicationActivationManager`, window shown). **Checked**, all brought it to the front.
- That the hover tooltip (`title` attribute) shows in the non-focusable island window; drop it if not. **Kept:** Yatin tried the installed 0.6.0 with his mouse and called it "perfect".
- The real list's size, key count and share of ambiguous keys; spot-check 20 artists, Indian artists included. **Checked** (dump of 2026-11-25): 473,929 artists, 569,984 names, 18.9 MB, 6.7% of names open search. All 10 IDs from MusicBrainz's live API match, and the 28 single-profile artists tried (Yatin's Spotify queue included) all have an ID.

## Not testable on Yatin's machine

- The classic (non-Store) Spotify installer: the exe-name match covers it by design.
- Other people's machines: no per-user setup exists, so nothing differs but the Spotify edition.

## Docs to update

README (feature line, credit to MusicBrainz, installer size), SECURITY (still no runtime network; the list ships with the app), ARCHITECTURE (artist list, `activate`), CONTRIBUTING (`bun run artists`, the 2 GB download and its cache folder), CLAUDE.md (decisions above). Release as 0.6.0.
