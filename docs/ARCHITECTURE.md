# Architecture

island is an Electron app with one always-on-top, transparent, click-through window at the top of the screen, a main process that watches the cursor, and two small C# helpers compiled with the C# compiler that ships with Windows.

- [Processes](#processes)
- [The island window](#the-island-window)
- [Glass rendering](#glass-rendering)
- [Media bridge](#media-bridge)
- [Equalizer](#equalizer)
- [Pages and swiping](#pages-and-swiping)
- [File shelf](#file-shelf)
- [Claude Code sessions](#claude-code-sessions)
- [droplet (Control Center)](#droplet-control-center)
- [Updates](#updates)
- [Settings file](#settings-file)
- [Tray icon](#tray-icon)
- [IPC reference](#ipc-reference)
- [Repository layout](#repository-layout)

## Processes

```mermaid
flowchart LR
  subgraph main["Electron main process (main.js)"]
    tick["Cursor poller<br/>16 ms tick"]
    win["Island window manager<br/>click-through + hit-testing"]
    tray["Tray + settings flyout"]
    store["Settings + shelf stores<br/>%APPDATA%\\island"]
    bridge["MediaHelper<br/>(media/helper.js)"]
    hub["Activity hub<br/>(activity/hub.js)"]
    cap["desktopCapturer<br/>source lookup"]
  end
  subgraph island["island.html (renderer)"]
    canvas["Canvas: notch path,<br/>shadow, glass"]
    pages["Pages: Music | Shelf | Claude Code"]
  end
  settingsR["settings.html (renderer)"]
  smtc["smtc.exe (C#)<br/>Windows media sessions,<br/>camera and mic use"]
  ctl["islandctl.exe (C#)<br/>Claude Code hooks, window focus"]

  tick --> win
  win <-- IPC --> island
  tray <-- IPC --> settingsR
  bridge <-- "stdin / stdout JSON lines" --> smtc
  ctl -- "named pipe" --> hub
  bridge --> island
  hub --> island
  cap --> island
  store <--> island
```

| Process or window | Role |
|---|---|
| **Main** (`main.js`) | Polls the cursor, opens and closes the island, switches click-through, and owns the tray, settings, shelf store, media helper, artist lookup, activity hub and updater. |
| **Island window** (`island.html`, `preload.js`) | Frameless, transparent, always on top, `focusable: false`, `backgroundThrottling: true`, `setContentProtection(true)`. Draws the notch on a canvas and hosts the pages. |
| **Settings flyout** (`settings.html`, `settings-preload.js`) | A 360 px frameless window with `backgroundMaterial: 'acrylic'`, placed like Windows' own tray flyouts. Hides when it loses focus. |
| **`smtc.exe`** (`media/smtc.cs`) | Child process that bridges the WinRT media APIs and reports which apps use the camera and microphone. Exits when its stdin closes. |
| **`islandctl.exe`** (`activity/islandctl.cs`) | Run by Claude Code hooks. Main also runs it briefly to read the foreground window and the Do Not Disturb state, to bring a terminal to the front, and to bring the music player forward when the song name is clicked (`activate`). |

All renderers use Electron's defaults: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. Each preload exposes a small `contextBridge` API (`window.island`, `window.settings`). No remote content is loaded.

## The island window

**Geometry (DIP).** The shape is 380×140. The window is 476×264: 48 px of horizontal padding and enough bottom padding for the spring overshoot, the 14 px concave ears and the drop shadow. It sits at the top center of the display under the cursor. Electron creates a frameless transparent window a few DIP wider than requested, so the bounds are set again after creation. The notch path's top edge runs 2 px above the window; on y = 0, anti-aliasing leaves the first pixel row partly transparent.

**Lifecycle and input.** The window is shown on the first open and then stays where it is, fully transparent and click-through while closed. It is not hidden, because of how Chromium handles input on Windows: when a window is hidden while Chromium still considers the page visible, Chromium hides its input child window (`Chrome_RenderWidgetHostHWND`) and only shows it again on the page-shown path. Clicks then reach the top-level window, which answers `WM_MOUSEACTIVATE` with `MA_NOACTIVATEANDEAT` (the window cannot be activated), so the button-down is discarded. Windows hides the window on its own too: display off in Modern Standby, the lock screen, a fully covering window. Keeping `backgroundThrottling` on lets Chromium see those as the page being hidden and shown, so input survives sleep. Hiding the window on close may work again with this setting but has not been re-tested.

**Open and close.** The main process polls `screen.getCursorScreenPoint()` every 16 ms.

| Parameter | Value |
|---|---|
| Hot zone | 240×3 DIP, centered on the top edge of the display under the cursor |
| Open delay | `openDelay`, default 150 ms in the hot zone (passing through to a browser tab does not open it) |
| Close delay | `closeDelay`, default 120 ms outside the shape plus a 10 px margin |
| Pinned or held | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>I</kbd> pins it; dragging the progress bar holds it open |

**Click-through.** The window ignores the mouse by default. The tick turns mouse input on only while the cursor is inside the shape, on a peek, or during a progress-bar drag. Electron's `{ forward: true }` forwarding does not reach the page on Windows, so hit-testing is done in the main process.

**Animation.** A damped spring is integrated at startup (semi-implicit Euler, dt = 1/600 s) and sampled into a CSS `linear()` easing with 65 stops, so CSS transitions move like springs. A `requestAnimationFrame` loop reads the island's size each frame and repaints the canvas silhouette until it has been still for 6 frames.

| Spring | Stiffness | Damping | About 95% settled |
|---|---|---|---|
| Open | 240 | 21 (about 6% overshoot) | 180 ms |
| Close | 560 | 48 (critically damped) | 210 ms |

The pages use their own springs; see [Pages and swiping](#pages-and-swiping).

## Glass rendering

`backdrop-filter` has nothing to blur in a transparent window, and DWM acrylic (`backgroundMaterial`, `SetWindowCompositionAttribute`) only fills a rectangle or an aliased `SetWindowRgn` shape. island composites its own acrylic instead:

1. **Exclude itself from capture.** `setContentProtection(true)` (`WDA_EXCLUDEFROMCAPTURE`, Windows 10 2004 and later) removes the window from screen capture, so it can capture what is behind it without seeing itself. As a result, the island does not appear in screen sharing, screenshots or recordings. It stays on with the solid background too, so a shared screen never shows song titles or Claude Code prompts.
2. **Capture.** `desktopCapturer` finds the screen source for the display, and the renderer opens `getUserMedia({ chromeMediaSource: 'desktop' })` at a third of the display resolution and up to 15 fps. Capture starts when the island opens or a peek shows, and stops 4 s after it closes.
3. **Crop and blur.** For each captured frame, the window's region plus a margin of 2.5 blur radii is drawn into an offscreen canvas. There is nothing above the top of the display, so the first row is stretched upward to keep the blur solid at the edge. A second canvas applies `blur(22px × scale) saturate(1.4)`.
4. **Composite** inside the notch path: blurred backdrop, a `luminosity` layer, a tint, the song tint (a uniform wash plus a radial glow from the artwork), 2.2% noise, and a 1 px inner hairline that skips the top edge. The *Transparency* setting thins the luminosity and tint layers.
5. **Theme.** `SystemUsesLightTheme` and `EnableTransparency` are read from `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize` on each open and on `nativeTheme` updates. With transparency effects off, the island is solid.

The song color is the most vivid hue in a 24×24 downsample of the artwork (12 hue bins, weighted by saturation squared and mid lightness). It becomes a UI accent and a deeper material tint, and fades between tracks.

## Media bridge

`media/smtc.cs` is a C# 5 console program compiled without any SDK. `media/helper.js` runs the .NET Framework compiler that ships with Windows (`%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`) against `System.Runtime.dll`, `System.Runtime.InteropServices.WindowsRuntime.dll` and the `Windows.Foundation`, `Windows.Media` and `Windows.Storage` contracts in `System32\WinMetadata`. `AsTask` needs the SDK's union metadata, so `IAsyncOperation<T>` is awaited by polling `Status`, with a 5 s timeout. Development builds compile it on first run into `media/bin/`; the installer ships it as `resources/smtc.exe`.

It follows `GlobalSystemMediaTransportControlsSessionManager.GetCurrentSession()`, falling back to any playing session, listens for media, playback and timeline changes, and merges bursts with a 60 ms debounce.

**stdout:** one JSON object per line.

| `type` | Fields |
|---|---|
| `state` | `app`, `title`, `artist`, `album`, `status` (`playing`, `paused`, `stopped`, `changing`, `opened`, `closed`), `position` and `duration` in ms (from the timeline's start), `updatedAt` (Unix ms of the position), `canToggle`, `canNext`, `canPrev`, `canSeek`; or `{ "type": "state", "none": true }` |
| `art` | `key` (app, title, artist, album), `mime`, `data` (base64 thumbnail, or `null`; retried on the next event when an app publishes the title before the artwork) |
| `error` | `message` |
| `privacy` | `cam`, `mic`: names of the apps using the camera / microphone now (see [Camera and mic dot](#camera-and-mic-dot)) |

**stdin:** one command per line: `toggle`, `next`, `prev`, `seek <ms>`.

The renderer extrapolates the position as `position + (now − updatedAt)` while playing, applies play/pause and seeks immediately, and ignores positions reported in the 1.5 s after a seek. `MediaHelper` restarts the helper with a growing delay, up to 5 times.

### Song change

While the island is open, a new song (app, title or artist changed) slides: the artwork and the title/artist block move 18 px out and fade with a 3 px blur (130 ms), then the new ones come in from 22 px on the other side (340 ms, `cubic-bezier(0.2, 0.9, 0.25, 1.12)`, the text 40 ms after the artwork), using the Web Animations API on those two elements only. They come in from the left within 4 s of the island's own Previous button, otherwise from the right. An artwork event that arrives during the slide-out is held; if the new song has no artwork yet when it slides in (`artKey`, `app|title|artist|album` as `smtc.exe` sends it, differs), the placeholder shows and the image fades in later. A change during a slide jumps straight to the slide-in. Closed or with Windows animation effects off (`prefers-reduced-motion`), the swap is instant.

### Camera and mic dot

A background thread in `smtc.exe` collects the process ids using each device and prints a `privacy` line only when the set of app names changes.

- **Camera:** Media Foundation's sensor activity monitor (`MFCreateSensorActivityMonitor`, after `MFStartup`; interface ids from the SDK's `mfidl.h`) calls `IMFSensorActivitiesReportCallback::OnActivitiesReport` whenever a process starts or stops using a camera. Each report lists every camera's processes. A process counts while `GetStreamingState` is true. Windows itself (explorer) also appears, not streaming, and is skipped.
- **Microphone:** the Core Audio sessions on the active capture endpoints (`IAudioSessionManager2` session enumerator). A session in the Active state is recording now. They are read every 2 s (about 3 ms), and right after a camera change. The island's own equalizer uses loopback on the playback device, so it never shows here.
- **Names:** the exe's file description ("Google Chrome"), else its file name split into words ("WindowsCamera" becomes "Windows Camera"; a Store app's exe can't be read). Process ids that no longer exist drop out.
- **Tests:** `ISLAND_PRIVACY_FAKE=<file>` replaces both sources with `cam <pid>` / `mic <pid>` lines.
- **Why not the registry:** the first version watched Windows' usage records (`HKCU\...\CapabilityAccessManager\ConsentStore\webcam` and `\microphone`, `LastUsedTimeStop` = 0 while in use). Since the November 2026 Windows updates (26H2 build 26300, KB5132688/KB5132061) they are no longer updated: entries carry `PersistedInDatabase = 1` and the usage goes to a database an app can't read.
- **Checked on the owner's PC:** the Windows Camera app and Google Meet in Chrome (camera and microphone).

Main forwards `{ cam, mic, closed }` (empty lists when *Camera and mic dot* is off) and shows the window if the closed notch needs it before the first open. The page shows 6 px dots in the top strip, centered over the equalizer, 10 px from the top: green for the camera, orange for the microphone, both side by side (camera first, 4 px apart) when both are in use. `layoutDots()` puts them on whole device pixels: size and gap become odd pixel counts (7 and 5 px at 100 % and 125 %, 9 and 7 at 150 %), the ring is one device pixel, and each dot's left/top is rounded from where its box sits in the window; at 125 % a plain 6 px dot is 7.5 px and the second one rendered half a pixel off, blurred and wider. In light theme they are `#248a3d` / `#c93400`. A 20×14 hover area shows the app names per device. The closed notch shows the same dots. With *Show it while the island is closed* on, `body.privacy-notch` sizes the closed island to 64×18 (before `.peek` and `.open` in the CSS, which win); the canvas draws it like any other size but always with the material's opaque fill and no song tint (screen capture may still run for 4 s after a close and would freeze its last frame there). It takes no mouse input. When it goes, `notch-out` keeps it 64 px wide while it shrinks, instead of widening to the closed 150 px.

### Song and artist links

The song name and, for Spotify, the artist's name are link spans (plain until hovered; only the text is clickable). The page sends `open-player` or `open-artist <index>`; main acts on its own copy of the media state.

- **Song name:** `islandctl activate <app id>` finds the front-most top-level window of the app the media session names: by the window's AppUserModelID, the packaged process's id (the Store Spotify: `SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify`), or the exe name with or without `.exe` (`Spotify.exe`, `Chrome`, `MSEdge`). It restores and focuses it like a terminal jump (`ok`/`failed`); a packaged app without a visible window (Spotify closed to the tray) is activated through `IApplicationActivationManager` (`launched`). For Spotify, main opens `spotify:` when that fails.
- **Artist name:** Spotify gives Windows only a song's first artist, so the artist text is one name (a comma belongs to it: "Tyler, The Creator"). `media/artists.js` looks it up in `artists.tsv` once per artist text and main sends `artists: [{ name, id }]` with the media state. A click opens `spotify:artist:<id>` (22 base-62 characters), or `spotify:search:<name, percent-encoded>` when the list doesn't know the name or several artists share it. A raw space in a search link cuts the query.
- **`artists.tsv`:** built by `scripts/build-artists.js` from MusicBrainz's JSON dump `artist.tar.xz` (names, aliases and URL relationships are CC0). Keys are normalized names (NFKC, lowercase, straight quotes, single spaces) and aliases except legal names; values the Spotify artist ID of an artist with exactly one Spotify URL that has not ended, or `*` for a key several artists share and for artists with several Spotify profiles (2.9%, e.g. Beyoncé; MusicBrainz doesn't say which is the main one, Spotify's search puts it first). An artist's own name wins over other artists' aliases. Lines are `key\tid`, sorted by the key's UTF-8 bytes. A lookup binary-searches the file by byte offset (about 25 reads of 512 bytes, 0.2 ms) and keeps nothing in memory; it runs once per song. The list ships as `resources/artists.tsv`; without it every artist opens a search. `bun run artists` rebuilds it when MusicBrainz has a newer dump or `FORMAT` in the script changed; `bun run dist` keeps a list built in the last 30 days.

### Next song, like and song facts (Spotify)

Spotify's desktop app ships `spotify_cli.exe`, which answers for the running, logged-in Spotify. It is undocumented. `media/spotify-cli.js` runs it and turns every failure into `null` or `false`; `media/spotify-extras.js` decides when.

- **When:** on open and on a song change while open: `queue list` (~0.3 s), then `library contains` and, once per song, `lookup` for the play count and release date. The queue again when the mouse reaches Next and it is older than 2 s. Nothing while closed or with another player.
- **Right song:** Windows (media state) and the tool disagree for a moment around a song change. An answer counts only when its current song has the title on show; otherwise one more try after 600 ms. Every payload carries a song number and a queue number, and what arrives or is asked for late is dropped. It also names its song: the page hears of songs and of this separately, so it uses a payload only for the song on show (title, artist and album).
- **Jump:** the queue is read again and the song found by its `uid` (a move takes a place, and the queue may have shifted), then `queue move <place> 0` and `next`; the skipped songs stay next in line. The page hears whether it worked: further clicks wait for that, and the text comes back if it did not.
- **Waiting:** from a song change until its queue is known (or given up), the payload says `waiting`, and a scroll on Next already belongs to the songs.
- **Page:** `spotify-view.js`. The text beside Next shows 120 ms after the mouse itself moved onto Next, leaves on a click or a song change, and returns when the mouse has left and come back, or on a scroll. In the last 5 seconds it shows by itself, unless one song repeats (`repeat` in the media state); the queue is read once more 8 seconds before the end. The cover has no tooltip on purpose: the names have theirs.

`next-scroll.js` (no DOM, tested against the real `paging.js`) sits in front of the pager. Each swipe gets one owner at its start, songs or pages, and keeps it until 200 ms of quiet, momentum included. Songs: a swipe that starts on Next, unless it is at least twice as much sideways over three events. Devices are told apart by comparing `wheelDelta` with the pixel delta:

| | Looks like | Songs |
|---|---|---|
| Precision touchpad | both equal | first after 30 px of finger travel, then every 60 px, at most one per 130 ms, none from momentum |
| Wheel with clicks | multiples of 120, or line/page units | one per click, at once; each click goes where the mouse is |
| Smooth wheel, older touchpad, pointing stick | anything else | one per 120 units, at most one per 130 ms |

## Equalizer

`eq.js` moves the bars with the audio that is playing.

1. **Capture.** `getUserMedia` with `chromeMediaSource: 'desktop'` for audio is Chromium's WASAPI loopback of the default output device: the mix Windows plays, not a microphone. An audio-only request hangs, so it also asks for a 16×16, 1 fps video track and stops it at once.
2. **Analysis.** An `AudioContext({ sinkId: { type: 'none' } })`, which opens no output stream, feeds an `AnalyserNode` (FFT size 2048). Each frame, the mean power of four bands (40–160, 160–600, 600–2400 and 2400–10000 Hz) is compared with that band's own 1 s average and spread, so the bars move on loud and quiet songs alike. Rise and fall are smoothed over 30 and 90 ms.
3. **Lifecycle.** It runs while the island is open and something is playing, and stops capturing 4 s after either ends. Before the first sound, if capture fails, and after 1.5 s of silence, the bars fall back to a CSS animation.

## Pages and swiping

The island keeps one size. Music, Shelf and, when it is on, Claude Code are pages side by side. `paging.js` (no DOM; it also runs in Node for tests) moves them with a spring:

- **While the fingers are down,** a critically damped spring (ω = 34/s, at most 3000 px/s) chases the finger position, at 0.75 of the wheel deltas and at most one page from where the swipe started. Past the first or last page the pages give up to 44 px.
- **When the fingers lift,** Chromium sends one wheel event with no delta. The pages then settle (stiffness 300, damping 27) on the page that the position plus 0.12 s of finger speed points to; a quarter of a page is enough. The spring keeps its speed, capped at 1400 px/s.
- **One page per swipe.** A precision touchpad keeps sending momentum for about a second after the lift, and a quick next swipe starts before it ends. Momentum is ignored; a new swipe counts when the deltas kick back in (at least 20 and 2.5 times the previous step) or turn the other way, from 150 ms after the lift, or after a 200 ms pause. Right after a lift the momentum can jump and even switch axes, which the 150 ms covers.
- **Without a lift event** (other touchpads), the pages settle 80 ms after the last event. A mouse wheel click (`wheelDelta` a multiple of 120, unlike a touchpad's, where `wheelDelta` equals `-deltaY`) moves one page.

These values were tuned by replaying a recorded touchpad session (874 wheel events, 25 swipes, sideways and up/down) through `paging.js`: every swipe lands on the intended page, moving at most about 50 px per frame.

A shelf with more files than fit scrolls sideways, and a long session list scrolls vertically, each until its end; after that, the pages move, but not on the momentum that carried the list to its end. Once a page swipe is running, all of its events go to the pages, even if a list slides under the cursor. The shelf dot shows the number of files, and the Claude Code dot the number of sessions working or waiting. Every open starts on Music (on Claude Code when opened from a peek) without sliding; dragging a file over the island switches to Shelf.

## File shelf

- **Drop in.** The window takes the mouse while the cursor is over the shape, so OLE drags from Explorer reach Chromium's drop target. Paths come from `webUtils.getPathForFile()` in the preload. Files without a path (for example an image dragged from a browser) are sent as an `ArrayBuffer` of up to 200 MB and written to `%APPDATA%\island\shelf-files\<uuid>\<name>`.
- **Store.** `shelf.js` keeps references, not copies, in `shelf.json` (up to 50 items; the oldest are removed first). Items whose file no longer exists are removed on open and after a drag out. Only files under `shelf-files` are ever deleted by the app.

  ```json
  [{ "id": "uuid", "path": "C:\\...\\file.png", "name": "file.png", "dir": false, "temp": false, "addedAt": 1794034087404 }]
  ```
- **Thumbnails.** `nativeImage.createThumbnailFromPath` (Windows shell thumbnails for images, video and PDF), falling back to `app.getFileIcon`.
- **Drag out.** The renderer cancels Chromium's `dragstart` and asks the main process to call `webContents.startDrag({ files, icon })`. That is a real `CF_HDROP` data object, so the target decides between copy and move as it does for an Explorer drag.
- **Multi-select.** A 400 ms long press without moving, or Ctrl+click, starts selecting; clicks select and deselect; dragging a selected file drags all selected files. *Done*, a drag out or closing the island ends it. Moving within the first 400 ms starts an ordinary drag of one file.

## Claude Code sessions

The feature is on while island's hooks are in Claude Code's settings (`activity/claude-hooks.js`, which follows `CLAUDE_CONFIG_DIR`). When it is off, the hub drops Claude Code's lines and forgets its sessions, and the pipe runs only if [droplet](#droplet-control-center) needs it; <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd> is not registered, and the Claude Code page is not shown. The state is read again at startup, on each open of the island or the flyout, and after the switch changes.

```mermaid
flowchart LR
  cc["Claude Code<br/>(any session)"] -- "hook JSON on stdin" --> ctl["islandctl.exe hook"]
  ctl -- "one JSON line over the<br/>named pipe island-&lt;user&gt;" --> hub["activity/hub.js<br/>(main process)"]
  hub -- "peek / banner / sessions" --> view["activity-view.js<br/>(island renderer)"]
  view -- "click: jump, answer" --> hub
  hub -- "islandctl focus / state" --> ctl2["islandctl.exe"]
  cc -- "PermissionRequest (waits)" --> ask["islandctl.exe ask"]
  ask <-- "question / answer on one<br/>pipe connection" --> hub
  cc -- "status line JSON" --> st["islandctl.exe status --tee"]
  st -- "usage line" --> hub
  st -- "same input" --> own["your status line command"]
```

1. **Hooks.** Each hook runs `islandctl.exe hook` in exec form (no shell) with `async: true`, so Claude Code never waits for it. The events are `UserPromptSubmit` (working), `Stop` and `StopFailure` (finished, or ended on an error), `Notification` (`permission_prompt` and `elicitation_dialog` mean Claude needs you; `idle_prompt`, the reminder a minute after a turn ends, is ignored), `PermissionRequest` (which tool a prompt is for; since 0.8.0 run as `islandctl.exe ask`, synchronously, see step 5), `PostToolUse`, `PostToolUseFailure` and `PermissionDenied` (Claude continued), `SubagentStart` and `SubagentStop` (subagents) and `SessionEnd`. A connection made by an older island lacks what was added since (`SubagentStart` in 0.5.0; `ask` and the status line wrapper in 0.8.0); island adds it by itself (`claude-hooks.js` `upgrade`) when all its hooks point at its own `islandctl.exe`.
2. **`islandctl.exe`** (`activity/islandctl.cs`, C# 5, built as a GUI program so no console window flashes). `hook` reads the hook JSON and keeps only a few top-level string fields; a small scanner skips `tool_input` and `tool_response`. Since 0.5.0 it also passes `agent_id` (set on every event fired inside a subagent), a flag when `prompt` starts with `<task-notification>` (a subagent reporting back; the prompt itself is never passed), and, on `Stop`, the ids of `background_tasks` entries that are subagents still running. It finds the Claude process (the first ancestor that is not a shell) and its terminal window (`AttachConsole` and `GetConsoleWindow`; in Windows Terminal that is a hidden pseudo-console window owned by the terminal window, hence `GetAncestor(GA_ROOTOWNER)`), and writes one line to the pipe, only when the pipe server runs as the same Windows user (`GetNamedPipeServerProcessId`, token SID). It connects with `SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`, so a server can identify the client but not impersonate it. It prints nothing, always exits 0, and stops at once if no island is listening. A run takes about 85 ms, in the background.
3. **Hub.** There is one session per `session_id`, labelled with its project folder (`island`, then `island 2` for a second session in the same folder). A session is shown as closed when its Claude process exits, and as idle after 2 minutes without events. Peeks follow these rules:
   - A finished peek shows for 5 s, only if the turn took 10 s or more and its terminal is not in front. A needs-you peek always shows and stays until that session continues, its permission prompt is answered in the terminal, or the peek is clicked or dismissed. Removing a row from the Claude Code page removes the session in any state; it returns with its next event.
   - If island starts during a turn, the first tool, permission or subagent event of a session not known to be working starts the turn, so its finish still peeks.
   - **Subagents.** Every event of a session carries the main session's id; one fired inside a subagent also carries its `agent_id`, and goes to that agent's entry, never to the session's own state. When the main agent's `Stop` lists subagents still running in the background, the session is *waiting* (shown as working, no peek). A `UserPromptSubmit` that is a report-back continues the same task; the final `Stop` finishes it and peeks once, timed from the user's prompt. A subagent the `Stop` does not list ended (a missed `SubagentStop`). A subagent's permission prompt makes the session need you (the permission request just before the notification says which agent asks); that agent's next tool event clears it. Waiting with no subagent left and no report-back within 60 s: finished anyway. On the page, `activity-rows.js` picks the lines: at most three per session (needs you, running oldest first, then done), a done one for 10 s, then `+N more`.
   - One peek at a time, needs-you first. A needs-you peek gives way to waiting peeks after 5 s and comes back afterwards.
   - Peeks wait while `SHQueryUserNotificationState` reports a fullscreen app, a presentation or quiet time, while Do Not Disturb is on (the shell's quiet-hours WNF state, which the notification state does not include), and while the PC is locked or asleep. Waiting peeks show afterwards without a sound, and are dropped after 30 minutes.
   - While the island is open, updates show as a one-line banner instead.
   - Sounds are made with Web Audio: rising for finished, a double tap for needs-you, falling for an error. Each peek sounds at most once.
4. **Peek and page.** A peek (300×40 DIP) is the same canvas silhouette, sprung to a smaller size. The main tick gives it the mouse while the cursor is on it, and its timer pauses meanwhile. The hot zone still opens the island, on the Claude Code page while a peek shows. Clicking a peek or a row, or <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd> (the latest session that needs you, else the latest that finished), runs `islandctl focus <hwnd>` (`AttachThreadInput` and `SetForegroundWindow`). This brings the terminal window forward, not a specific tab.
5. **Answers and usage (0.8.0).**
   - **Ask.** `PermissionRequest` runs `islandctl.exe ask` without `async` and with `timeout: 600`, so Claude Code waits for it while its terminal prompt shows too; whichever answers first wins (Claude ends the hook when the terminal answers). `ask` sends the usual event line plus `ask` (a random 16-hex id), `act` (what is asked: the command; the file and its change, `- ` old and `+ ` new lines; the file and content of a write; the URL or search; any other tool's whole input as JSON; at most 2,000 characters, `cut` past that), `desc` and `always`, and keeps the connection open. It answers only to a pipe server of the same Windows user (`GetNamedPipeServerProcessId`, token SID), and exits with its Claude process or after 610 s. The reply `{"id","answer"}` becomes Claude Code's decision: `allow`; `always` = allow plus the first permission suggestion as `updatedPermissions`, verbatim; `deny` with a message. Anything else, or a closed connection, prints nothing and the terminal decides.
   - **The always label** describes exactly what the suggestion applies: every rule (`Bash(npm test:*), Read`) or folder (`files in C:\work`) and where Claude keeps it (`for this session`, `in this project`, `in this project (shared)`, `in every project`). Unknown types or destinations, `setMode` other than `acceptEdits`, more than 10 items, more than 160 characters, or control, bidi or invisible characters: no label, and the island offers no *Always allow*.
   - **Hub.** Questions are kept by id with their connection, oldest first, at most 20. One goes when it is answered, when its connection closes (before 590 s that means it was answered in the terminal), when its session ends or is removed from the page, or when Claude moves on in that session or agent (`UserPromptSubmit`, `Stop`, `StopFailure`, `SessionEnd`; a tool's own `PostToolUse`, `PostToolUseFailure` or `PermissionDenied` only for a question about that tool). A cut question accepts only `deny`; `always` needs a label. An `ask` line that doesn't become a question (flood, bad session id, too many waiting) gets its connection closed, so the hook gives up at once. An answer settles only the prompt the session's needs-you is about (`needsAgent`); when another prompt of the session waits, the needs-you goes on about that one, and with none it ends. That includes a prompt `ask` gave up on after 10 minutes, which still waits in the terminal: the session remembers it (`gaveUp`) until that agent's next event. If Claude's `permission_prompt` notification hasn't come 8 s after a question, the session needs you anyway (that notification normally brings the peek, a few seconds into the prompt).
   - **Renderer.** A permission peek with a waiting question grows to 360×118 DIP (`ASK_W`/`ASK_H`, the main tick's hit rect too): who asks (session › agent), "n of N", *Terminal ↗*, the request in a monospace chip (line breaks as `⏎`, hidden characters as `�`) and Deny / Always allow / Allow. Allow only when the chip shows it whole (the text's fractional width with 4 px spare); otherwise Deny / Review, which opens the island on the Claude Code page with the request in full. An answer shows its result in the pill for a second (also after Claude has moved on and main ended the peek), or "Already answered" when the terminal was first, then the next question. On the page, a row with a question reads *needs you* and unfolds it under itself (one at a time, the oldest unless picked), kept in view until the wheel moves the list.
   - **Usage.** Claude Code gives `rate_limits` only to its status line, so connecting wraps it: `"<islandctl>" status --tee | (` newline, the user's command, newline `)`, or `"<islandctl>" status` when there was none (Claude Code runs status lines with bash on Windows). `status` reads stdin, copies it to stdout and closes stdout (so the user's command gets end of input at once), then sends `{"event":"Usage","five":{"p","r"},"week":{"p","r"}}` with a 300 ms pipe timeout. Disconnecting unwraps it to the exact original. The hub keeps the latest values and drops a window once its reset time passes. The page shows them at the bottom (`5-hour ▬ 42%   Week ▬ 18%`) or in the header (`5h`/`Wk`), setting `claudeUsagePos`; orange from 80 %, and at 100 % red text with the reset time. The title "Claude Code" never wraps or shrinks; only the summary next to it shortens.

## droplet (Control Center)

[droplet](https://github.com/Prahaar123/droplet) is a separate app. Neither installs, configures or controls the other: they open each other's settings, and droplet reports connections. The agreement is `docs/ISLAND-LINK.md` in droplet's repository; `activity/droplet.js` holds what island knows of it. Without droplet, nothing of it shows: no tabs, no switch, and the settings keep their height.

- **Installed?** `app.getApplicationNameForProtocol('prahaar-droplet://')`, asked at start and on each open of the island or the flyout (`refreshPipe`), never stored. It notices an install or removal without a restart, and the pipe opens or closes to match.
- **Pipe.** The hub's `setSources({ claude, droplet })` opens the pipe while either is wanted: Claude Code on, or droplet installed with `connectionPeeks` on. Each source's lines count only while it is on, and switching one off clears only its own peeks. A line is `{"v":1,"src":"droplet","event":"Connection","kind":"wifi"|"bt","name","connected","t"}`; one wrong field drops it.
- **Peeks.** Icon, name, a small ringed dot (`.link-dot`, green or red) and the word *Connected* or *Disconnected*, for 2.5 s, silent; a click closes it. The dot stays beside the word, so it can't pass for the camera and mic dots. Newer news about the device that shows changes the peek in place, for another 2.5 s, after the same check for fullscreen and Do Not Disturb as a new one (either ends the peek); when other peeks wait, it takes its turn instead. A long name is shortened, never the status. From the pipe message to the peek takes about 30 ms, nearly all of it `islandctl state`, which has to say first whether a fullscreen app or Do Not Disturb is on; the text is readable about 0.15 s after the message. They wait for fullscreen, Do Not Disturb and the lock like the others, but at most 10 s, then they are dropped. Only the latest per device is kept (Wi-Fi counts as one device), at most three wait. They come after every Claude Code peek. While Claude Code waits for you they wait, and one that is showing goes at once; a needs-you peek never gives way to them, except one already answered on the island (after 1.5 s; the answer keeps that time also when Claude moves on sooner). *Waits* (`claudeWaits`) means a question is open (its `islandctl ask` is still connected) or a needs-you peek has not been answered, clicked or dismissed; a session's state `needs` is not enough, since it lasts until Claude's next event, which comes late after a long command and never after Esc. `island.log` says for each connection whether it was shown, held, dropped or removed, and why, without its name. While the island is open: the banner, also 2.5 s, unless Claude waits. It lets the banner before it have its time (Claude Code's 4 s) unless that was about the same device, and becomes a peek if the island closes first. The hot zone opens the island on Music during one.
- **Tab.** The tabs show only while droplet is installed. `droplet-tab.js` decides what the *Control Center* tab does. Running (`islandctl running droplet`: that exe name in this Windows session): it opens `prahaar-droplet://settings?x=&y=` at the flyout's position and hides the flyout 150 ms later, so droplet can take the focus. Installed but off: a switch opens the same link, which starts droplet; the flyout closes when droplet takes the focus, or 2.5 s after its process is up, and the switch goes back to off if it hasn't started within 10 s; clicking the tab again meanwhile changes nothing. Removed while the settings are open: back to the Island page, without tabs. This page keeps the height of the Island tab, because the flyout is anchored at its bottom edge and a shorter one would move the tabs.
- **Link to island** (`link.js`). `yatin-island://settings`, optionally `?x=<n>&y=<n>` in DIP, shows the flyout with its top left corner there until it hides; after that the tray's corner counts again. The top edge stays put, also when the page grows: too tall for the room below it, the window gets shorter and the page scrolls. It moves sideways only to fit the nearest work area, and up only when fewer than 240 px would be left. droplet does the same, so the tabs don't jump between the two. Registered by `scripts/installer.nsh` and `store/extensions.xml`. Any website can open it, so everything else is ignored, and a command line with a link is read for nothing but the link (`ARGS` in `main.js`). It works whichever build Windows starts for it, so it comes before the `sameProgram` check.

## Updates

`updater.js` updates the installed app from GitHub Releases, with no dependencies. Development copies never update themselves.

1. **Check.** A minute after start and then every 6 hours (with *Update automatically* on), or on *Check now* in Settings, it requests `api.github.com/repos/yatinannam/island/releases/latest` through Electron's `net.fetch` (system proxy settings apply). Drafts and prereleases are ignored. A release counts when its tag `vX.Y.Z` is newer than the running version and it has an asset named `island-setup-X.Y.Z.exe`.
2. **Download.** The asset must come from `https://github.com/yatinannam/island/releases/download/`, have a plausible size, and carry the `sha256:` digest that GitHub publishes for release assets. It streams into `%TEMP%\island-update\island-setup-X.Y.Z.exe.part`, hashing as it goes; a size or SHA-256 mismatch deletes it. A verified file from an earlier run is reused.
3. **Install.** The NSIS installer runs detached with `--updated /S --force-run`: it waits for island to exit, installs silently over the same per-user folder (settings, shelf, login item and tray GUID stay, since the paths do not change) and starts island again. island then quits. This happens on *Restart* (Settings, or the tray menu's *Restart to update*), or on its own once the PC has had no input for 10 minutes while the island, a peek and the flyout are all closed.
4. **Clean up.** A minute after start, installers of the running version or older and unfinished downloads are deleted. The installer that just ran may still hold its file at startup, so this waits, and a locked file is skipped.

For tests, `ISLAND_UPDATE_URL` can point the check at a local server (`http://127.0.0.1` or `localhost` only); downloads must then come from that server. It also enables updates in a development copy.

## Microsoft Store build

The same code is also packaged for the Microsoft Store (`bun run dist:store`), which signs it. `edition.js` holds what differs, decided by `process.windowsStore`. Inside a package, registry writes and new files in `%APPDATA%` are private to it, and its folder can change with every update. So in the Store build:

- **Updates** come from the Store; `updater.js` never runs and its card is hidden.
- **Start with Windows** is a startup task in the manifest (`store/extensions.xml`), off until the user turns it on. The settings row opens Windows' startup apps page.
- **Always show icon** is hidden: the registry write would never reach Explorer. The tray GUID is the same for every version, so the choice the user makes in Windows survives updates.
- **Claude Code hooks** run `islandctl.exe` through its app execution alias (`%LOCALAPPDATA%\Microsoft\WindowsApps\islandctl.exe`), a path that updates don't change. If the user turned the alias off, the Claude Code row says so.
- **Stored drops** keep the path Windows redirected them to (`fs.realpathSync.native`), because other apps can't see the `%APPDATA%` one.
- **Capture border.** Windows draws a colored border (pink on 26H2) around a screen while it is captured, so around the whole screen whenever the glass runs. Chromium asks for no border, which Windows grants an unpackaged app, but a packaged one also needs the `graphicsCaptureWithoutBorder` capability (`uap11`, in `store/appxmanifest.xml`, electron-builder's template with its own Capabilities) and the user's consent. At launch main runs `islandctl borderless` (`GraphicsCaptureAccess.RequestAccessAsync(Borderless)`, with the package's identity) and logs the answer; Windows takes it from *Privacy & security > Screenshot borders* (on a fresh install it answered `Allowed` without a prompt). The first capture waits for the answer, at most 3 s.

## Settings file

`%APPDATA%\island\settings.json`, validated and clamped on load, written 400 ms after the last change.

| Key | Default | Range | Meaning |
|---|---|---|---|
| `glass` | `true` | bool | Glass or solid background |
| `transparency` | `35` | 0–100 | How much the glass shows through |
| `songColor` | `55` | 0–100 | Strength of the artwork tint (0 is off) |
| `openDelay` | `150` | 0–600 ms | Time in the hot zone before opening |
| `closeDelay` | `120` | 0–1000 ms | Time outside the island before closing |
| `claudeSound` | `true` | bool | Sounds for Claude Code peeks |
| `autoUpdate` | `true` | bool | Check for, download and install updates automatically |
| `privacyDot` | `true` | bool | The camera/mic dot |
| `privacyClosed` | `false` | bool | Also show it in a small notch while the island is closed |
| `claudeUsagePos` | `'bottom'` | `'bottom'`, `'header'` | Where Claude plan usage shows on the Claude Code page |
| `connectionPeeks` | `true` | bool | Wi-Fi and Bluetooth peeks from droplet; without droplet installed it does nothing and is not shown |
| `trayPromotedGuids` | `[]` | string[] | Internal: tray icons already moved to the taskbar once |

*Start with Windows* is not stored here; it is the login item of the running executable (`app.setLoginItemSettings`). The Claude Code switch is not stored either; it reflects Claude Code's own settings. Changing a look setting keeps the island open on the primary display as a live preview until the flyout closes.

## Tray icon

- **Icon.** `icon.js` draws a screen outline with the notch from signed distance fields, 4×4 supersampled, at 16, 20, 24 and 32 px, white on a dark taskbar and near-black on a light one. The same shapes produce the app icon.
- **Identity.** Windows ties an unsigned app's tray GUID to one executable path, so the GUID is derived from `process.execPath` (SHA-1 in UUID v5 layout). The development copy, `dist\win-unpacked` and the installed app each get their own, stable across restarts.
- **Visibility.** Windows puts new tray icons in the `^` overflow. On the first run for each GUID, `tray-visibility.js` finds the icon's entry under `HKCU\Control Panel\NotifyIconSettings` by `IconGuid` (querying only that value; a full search is slow because every entry stores a PNG) and sets `IsPromoted` to 1. It checks again after 1.5 s, because Explorer may write its default just after creating the entry. After that, *Always show icon on taskbar* in the flyout or Windows' own taskbar settings control it.

## IPC reference

Island window (`preload.js`, `window.island`):

| Direction | Channel | Payload |
|---|---|---|
| renderer → main (invoke) | `snapshot` | returns `{ config, media, art, shelf, activity }` |
| main → renderer | `island-state` | `'open'` or `'closed'` |
| main → renderer | `open-page` | page for the next open (0 Music, 2 Claude Code) |
| main → renderer | `peek` / `banner` | `{ key, session, kind, label, tool, durationMs, chime }` or `null`; from droplet `kind` is `connected` or `disconnected`, with `icon` (`wifi` or `bt`) and `session` = `conn:<n>` |
| main → renderer | `activity` | `{ connected, sessions: [{ id, label, state, needsKind, tool, turnStart, durationMs, endedAt, lastEventAt, agentsUsed, agents: [{ id, label, type, state, tool, askTool, startedAt, endedAt, lastEventAt }], canJump }], questions: [{ id, session, label, agentId, agent, tool, act, cut, desc, always, at }], usage: { five: { p, r }, week: { p, r } } or null, usagePos }`; `connected` is `'off'` when the feature is off |
| main → renderer | `config` | `{ glass, dark, transparency, songColor }` |
| main → renderer | `capture` | `{ sourceId, display, window }` (bounds in DIP) |
| main → renderer | `media-state` / `media-art` | the helper's `state` (plus `artists: [{ name, id }]` for Spotify) / `{ key, url }` |
| main → renderer | `shelf` | `[{ id, name, dir, thumb }]` |
| renderer → main | `media-cmd` | `toggle`, `next`, `prev` or `seek <ms>` (validated) |
| main → renderer | `spotify` | `{ song, rev, title, artist, album, next: [{ name, artist }], waiting, liked: boolean or null, facts }` (also in `snapshot`) |
| renderer → main | `spotify-refresh` / `spotify-like` | none / `{ song, on }` |
| renderer → main (invoke) | `spotify-jump` | `{ rev, n }`; returns whether it worked |
| renderer → main | `open-player` / `open-artist` | none / index into the media state's `artists` |
| main → renderer | `privacy` | `{ cam: string[], mic: string[], closed }` (also in `snapshot`) |
| renderer → main | `hold` | `boolean` (progress-bar drag) |
| renderer → main | `shape-size` | island height for hit-testing |
| renderer → main | `shelf-add` / `shelf-add-data` | `string[]` / `{ name, bytes }` |
| renderer → main | `shelf-remove` / `shelf-open` / `shelf-clear` / `shelf-drag` | id / id / none / `string[]` |
| renderer → main | `peek-click` / `peek-dismiss` / `activity-jump` / `activity-dismiss` | session id |
| renderer → main (invoke) | `activity-answer` | question id, `allow`, `always` or `deny`; returns whether it counted |
| renderer → main | `activity-review` | none: opens the island on the Claude Code page while a peek shows |
| renderer → main | `debug` | string, logged with `ISLAND_DEBUG=1` |

Settings flyout (`settings-preload.js`, `window.settings`): `settings-get` (invoke), `settings-set` (partial settings), `settings-action` (`quit`, `hide`, `pin`, `start-with-windows-on`/`-off`, `tray-shown-on`/`-off`, `shelf-clear`, `claude-on`/`-off`, `startup-apps` (Store build), `update-check`, `update-install`, `tab-island`, `tab-droplet`, `droplet-on`) and `settings-size` (the page's natural height). The main process sends `settings`, `settings-shown` and `settings-hiding`; the page fades its content out before the window hides.

## Repository layout

```
main.js                   main process: cursor poller, windows, tray, IPC
preload.js                window.island bridge
island.html               island renderer: canvas glass, Music, Shelf and Claude Code pages
paging.js                 page swiping: follows the fingers, settles with a spring
next-scroll.js            whether a scroll is for the songs on Next or for the pages
spotify-view.js           next song beside Next, like and song facts on the cover
eq.js                     equalizer bars from system audio loopback
activity-view.js          Claude Code peeks, page, banner and sounds
activity-rows.js          which subagent lines show under a session (also loads in Node, for tests)
diag-log.js               island.log: local timings around sleep and slow opens
edition.js                what differs in the Microsoft Store build
test/                     node --test (bun run test): islandctl, hub rules, hooks, agent lines, artist list, shelf, Store build; test/pages: the real pages offscreen
activity/hub.js           Claude Code sessions and peek rules (main process, named pipe)
activity/droplet.js       the Control Center app: its lines on the pipe, its links, whether it is installed
droplet-tab.js            the Control Center tab in the settings: open droplet's settings, or start it
activity/claude-hooks.js  the Claude Code switch: island's hooks and status line wrapper in Claude Code's settings
activity/helper.js        compiles and runs islandctl.exe
activity/islandctl.cs     hook bridge, permission answers (ask), plan usage (status), foreground and Do Not Disturb state, window focus, app activation, whether a program runs (C# 5)
link.js                   yatin-island://settings: parsing and placing
settings.html             settings flyout
settings-preload.js       window.settings bridge
settings.js               settings store (validation, delayed save)
shelf.js                  shelf store
updater.js                updates from GitHub Releases (check, verified download, silent install)
icon.js                   tray and app icon renderer
tray-visibility.js        keeps the tray icon on the taskbar
media/smtc.cs             WinRT media bridge and camera/mic watcher (C# 5)
media/helper.js           compiles, starts and reads smtc.exe
media/artists.js          artist name -> Spotify ID lookup in artists.tsv
media/spotify-cli.js      runs Spotify's own command-line tool
media/spotify-extras.js   when to read the queue, like and facts; jump and like
scripts/                  build-helper.js, make-icon.js, build-artists.js, readme-images.js, store-images.js (tiles), png.js
scripts/installer.nsh     GitHub installer: registers the yatin-island link
store/extensions.xml      Store package: islandctl.exe's alias, the startup task and the link
store/appxmanifest.xml    Store package manifest: electron-builder's template + borderless capture
docs/                     this file and the README images
```
