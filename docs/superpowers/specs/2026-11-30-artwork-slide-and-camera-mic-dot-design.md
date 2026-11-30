# Artwork slide and camera/mic dot: design

2026-11-30. Chosen by Yatin from a clickable demo (https://claude.ai/artifact/LKPjJEr6ddKTDCsqNeLguf). The dot's look and place are the pick of three design reviewers (Apple-HIG, Fluent and accessibility lenses), which Yatin accepted. Calls marked *(my call)* are Claude's.

## Why

Two small touches Yatin wanted after seeing them: the music page should show a song change instead of swapping text in place, and the island should say when an app is using the camera or microphone, as macOS does with its green and orange dots.

## Dropped in the same conversation (keep dropped)

Song-change peek, always-visible mini pill while music plays, battery peek ("remove completely from our plans").

## 1. Artwork slide on song change

- When the song changes while the island is open, the artwork and the title/artist block slide out (130 ms, 18 px, fade, 3 px blur) and the new ones slide in from the other side (340 ms spring-like `cubic-bezier(0.2, 0.9, 0.25, 1.12)`, 22 px, the text 40 ms after the artwork). This is the demo's "Slide" style *(my call: Yatin liked the demo without picking a style; Slide was the default)*.
- Direction: in from the right after next or a song that ends on its own; from the left after previous. The island knows only its own button presses: a change within 4 s of pressing previous slides from the left, anything else from the right.
- While the island is closed, the swap is instant (nothing is on screen). With Windows animation effects off (`prefers-reduced-motion`), instant.
- The artwork image often arrives a moment after the title. During the slide-out the old image stays; if the new song's image has not arrived when the new content slides in, the placeholder shows and the image fades in when it comes (the existing 250 ms fade).
- Renderer only (`island.html`, Web Animations API on two small elements). No cost outside a song change.

## 2. Camera and mic dot

- **Look and place (reviewers' pick):** one 6 px dot in the island's top strip, top right: its right edge 24 px in (over the equalizer's right edge), centered on the page dots' line. *(Changed after Yatin used 0.7.1: "too top"; now centered over the equalizer, center 10 px from the top. Also changed: a green and an orange circle, both shown when both devices are in use; Yatin read one dot and a square mic dot as bugs.)* Green while the camera is in use (a camera usually brings the mic), otherwise orange while only the mic is. The mic dot is a rounded square so the two differ without color (red-green color blindness). Flat, with a 1 px `rgba(0,0,0,0.35)` ring, no glow. It fades and scales in from 0.6 (180 ms) and does not pulse. Same place on every page.
- **Colors:** dark theme `#30d158` / `#ff9f0a`; light theme `#248a3d` / `#c93400` (3:1 or more on the light material).
- **Tooltip:** a 20x15 px hover area; after 120 ms a small tooltip under the dot lists the apps: `Camera: Google Chrome`, `Microphone: Discord`.
- **Closed island (setting, off by default):** while the camera or mic is in use and the island is closed, a small notch (64x18 px body plus ears) holds the dot. It uses the island's own canvas silhouette; it does not start screen capture, so it draws the material's opaque "waiting" fill (near-black in dark theme). It takes no mouse input (the top-edge hover still opens the island). A peek or an open island takes its place.
- **Settings:** a new "Camera and mic" card in the flyout: *Camera and mic dot* (default on) and *Show it while the island is closed* (default off, disabled while the first is off) *(my call: the dot on by default; the closed notch changes today's invisible closed island, so it waits for an opt-in)*.
- **Detection (as shipped in 0.7.1):** `smtc.exe` gets camera use from Media Foundation's sensor activity monitor (a callback per change, `GetStreamingState`) and microphone use from the Core Audio capture sessions (Active state, read every 2 s), then maps process ids to app names. Checked with the Camera app and Google Meet on Yatin's PC. The registry design below shipped in 0.7.0 and never fired on his PC: since the November 2026 Windows updates, those values are frozen (`PersistedInDatabase = 1`).
- **Detection (0.7.0, replaced):** `smtc.exe`, which already runs all the time, watches `HKCU\...\CapabilityAccessManager\ConsentStore\webcam` and `\microphone` with `RegNotifyChangeKeyValue` (no polling; a 60 s safety rescan). An app is using the device while its `LastUsedTimeStop` is 0. It emits `{"type":"privacy","cam":[names],"mic":[names]}` when the set changes. Names: an unpackaged exe's file description ("Google Chrome"), a packaged app's name split into words ("MS Teams"). Checked on Yatin's PC: the island itself has no microphone entry, so its audio loopback does not trigger the dot. *(My call: inside smtc.exe rather than a new process or polling `reg.exe`, to add no process and no periodic work.)*
- **Privacy:** app names stay on the PC; island.log gets counts only.

## Not covered

- System services that use the camera are recorded under `HKLM`; only `HKCU` is watched.
- Which display shows the closed notch on multi-monitor setups: the one the island was last on (the primary before the first open).

## Build order

1. `smtc.exe` watcher + `MediaHelper` `privacy` event, tested against a scratch registry root (`ISLAND_PRIVACY_ROOT`), never the real store.
2. Settings (`privacyDot`, `privacyClosed`), main (`privacy` IPC, show the window for the closed notch), preload, the flyout card.
3. Island page: dot, tooltip, closed notch, artwork slide.
4. Check in the dev app: slide via an offscreen harness with a fake media feed (no skipping Yatin's music); the dot with a fake entry under `ISLAND_PRIVACY_ROOT`; one real check with Yatin's camera at the end.
5. Docs, 0.7.0, installer.
