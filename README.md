<div align="center">

<img src="docs/images/icon.png" width="88" height="88" alt="island app icon">

# island

**A notch-style panel for the top of your Windows screen.**<br>Hover the top edge to control music, keep files at hand and follow your Claude Code sessions.

[![Latest release](https://img.shields.io/github/v/release/yatinannam/island?style=flat-square&label=release&color=2b2b30)](https://github.com/yatinannam/island/releases/latest) ![Windows 10 and 11](https://img.shields.io/badge/Windows-10%20%7C%2011-2b2b30?style=flat-square) [![MIT license](https://img.shields.io/github/license/yatinannam/island?style=flat-square&color=2b2b30)](LICENSE)

[**Download**](https://github.com/yatinannam/island/releases/latest) &nbsp;·&nbsp; [Features](#features) &nbsp;·&nbsp; [Install](#install) &nbsp;·&nbsp; [Usage](#usage) &nbsp;·&nbsp; [Claude Code](#claude-code) &nbsp;·&nbsp; [Troubleshooting](#troubleshooting) &nbsp;·&nbsp; [Architecture](docs/ARCHITECTURE.md)

<br>

<img src="docs/images/hero.png" alt="The island open at the top of the screen, playing Paper Lanterns by Ines Kade, on a glass background">

</div>

## Features

### Music from any app

Shows what is playing in any app that uses Windows' media controls, such as Spotify, web browsers and Media Player. Play, pause, skip, and click or drag the progress bar to seek. The equalizer bars follow the audio that is playing. Click the song name to bring the app that plays it to the front; with Spotify, click the artist to open their profile.

With Spotify's desktop app there is more:

- **Next song:** hover Next to see what plays next. Scroll there to look further down the queue, and click to jump to the song you see. In a song's last 5 seconds the next one shows by itself.
- **Like:** double-click the cover to add the song to your Liked Songs; a small heart marks songs you like. Double-click again to take it back.
- **Song facts:** hover the cover for the play count and the year.

<img src="docs/images/music.png" alt="Music page: artwork, title, artist, progress bar, and previous, pause and next buttons">

### File shelf

Drop files, folders or images from a browser onto the island, and drag them into any app later. Long-press a file or Ctrl+click to select several and drag them out together.

<img src="docs/images/shelf.png" alt="Shelf page with five files">

### Claude Code sessions (optional)

Lists your Claude Code sessions and what each one is doing: working, waiting for your input, or finished. Subagents get their own lines under their session, so you can see what each one is up to, and a session that is waiting on its subagents finishes once, when they are all done. Your plan's usage, the 5-hour and weekly limits, shows at the bottom of the page or in its header. Off by default; turn it on in Settings.

<img src="docs/images/claude-code.png" alt="Claude Code page: a session waiting on one subagent, Explore, which is running Grep; below, 5-hour usage 42% and week 18%">

When Claude asks for permission, the island shows what it wants to do, and you can answer right there: **Allow**, **Always allow** (when Claude offers it) or **Deny**. Questions from several sessions or subagents come one at a time. The terminal asks as usual too, and whichever you answer first counts.

<img src="docs/images/ask.png" alt="A permission peek: island asks to run npm test -- --watch=false, with Deny, Always allow and Allow">

When a task finishes or Claude needs your input, the closed island shows a small notification, a *peek*. Click it, or press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd>, to switch to that session's terminal.

<img src="docs/images/peeks.png" alt="Two peeks: api finished in 2m 14s, and island needs your input for Bash">

### More

- A glass background that blurs the desktop behind the island, like Windows acrylic, tinted by the album art. It follows light and dark mode; a solid background is available in Settings.
- Spring animations for opening, closing and switching pages. When you swipe, the pages follow your fingers and settle on the next page. A new song slides in from the side you skipped to.
- A small green dot while an app uses your camera and an orange one while an app uses your microphone, like on a Mac. Hover them to see which apps. A setting also shows them in a tiny notch while the island is closed.
- Works together with [droplet](https://github.com/Prahaar123/droplet), a separate Control Center app, if you have it: their settings open from each other's, and the island shows a small peek when Wi-Fi or a Bluetooth device connects or disconnects.
- Never takes focus from the app you are typing in, lets clicks through while closed, and holds peeks while a fullscreen app or Do Not Disturb is on.
- Works over fullscreen videos and games too: rest the cursor at the top and the island drops down.
- Can start with Windows, and keeps itself up to date: through the Microsoft Store, or from GitHub Releases while your PC is idle.
- About 1.5% of one CPU core when idle.

## Install

Requires Windows 11, or Windows 10 version 2004 or later (x64).

### Microsoft Store (recommended)

Get [**island by yatin**](https://apps.microsoft.com/detail/9PGSL5NCNNVW) from the Microsoft Store, then move the cursor to the top-center edge of the screen.

The Store version is signed by Microsoft, so it also installs on PCs with Smart App Control on, and the Store keeps it up to date. Two settings live in Windows instead of island: *Start with Windows* (Settings > Apps > Startup) and keeping the tray icon on the taskbar (drag it out of the ^ menu once). Its settings and shelf are removed when you uninstall it.

### Installer from GitHub

1. Download `island-setup-<version>.exe` from the [latest release](https://github.com/yatinannam/island/releases/latest).
2. Run it. It installs for the current user, without administrator rights, into `%LOCALAPPDATA%\Programs\island`, adds a Start menu entry and starts island. Installing over an earlier version updates it and keeps your settings and shelf. From version 0.4.0 on, island updates itself; earlier versions need this one manual install.
3. Move the cursor to the top-center edge of the screen.

> [!NOTE]
> The installer is not code-signed. On PCs with Smart App Control on, Windows blocks it with no way around it: use the Microsoft Store version there. Elsewhere SmartScreen may show *Windows protected your PC*. Choose **More info**, then **Run anyway**. First compare the file's hash with the SHA-256 in the release notes:
>
> ```powershell
> Get-FileHash .\island-setup-<version>.exe -Algorithm SHA256
> ```

Settings, the shelf and a small timing log are stored in `%APPDATA%\island`. Uninstalling from *Settings > Apps* leaves that folder in place. Use one version at a time: both share that folder, and only one island runs.

## Usage

| Action | How |
|---|---|
| Open the island | Move the cursor to the top-center edge of the screen |
| Switch pages | Swipe or scroll on the island, or click the dots at the top |
| See what plays next (Spotify) | Hover Next; scroll on it for later songs, click to jump to the one shown |
| Like the song (Spotify) | Double-click the cover |
| See a song's play count and year (Spotify) | Hover the cover |
| Seek | Click or drag the progress bar |
| Go to the player, or to the artist in Spotify | Click the song name, or the artist's name |
| Add files to the shelf | Drop them on the island |
| Use a file from the shelf | Drag it into any app, or double-click to open it |
| Pin the island open | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>I</kbd> |
| Answer Claude Code's permission prompt | Allow, Always allow or Deny on its peek, or on the Claude Code page |
| Go to the Claude Code session that needs you | Click its peek, or <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd> |
| Open Settings | Click the tray icon |
| Quit | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Q</kbd>, or right-click the tray icon |

Settings include the background (glass or solid), transparency, album-art tint, open and close delays, starting with Windows, keeping the tray icon on the taskbar, the camera and mic dot, clearing the shelf, Claude Code (with where its usage shows), and updates.

With droplet installed, Settings have two tabs. **Island** holds all of the above. **Control Center** opens droplet's own settings in the same place, or, while droplet is off, shows a switch that starts it.

The Island tab then also has **Wi-Fi and Bluetooth**, the switch for its peeks. They are silent, last 2.5 seconds, wait up to 10 seconds for a fullscreen app or Do Not Disturb to end (after that they are dropped), and never appear while Claude Code needs you.

## Claude Code

Claude Code support is off by default. To turn it on, open Settings from the tray icon and switch on **Claude Code**. The app backs up `~/.claude/settings.json` (or the `settings.json` in `CLAUDE_CONFIG_DIR`), then adds its hooks; your other hooks and settings stay as they are. Running sessions pick up the change on their own. Switching it off removes only those hooks, along with the Claude Code page and <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd>.

Claude Code tells only its status line about your plan's usage, so the app also puts a small step in front of your status line command: it reads the usage and passes the same input on to your command, so your status line looks as before. Switching Claude Code off puts your status line back exactly as it was. Usage shows for Pro and Max plans, once a session has drawn its status line.

| When a session | The island |
|---|---|
| Is working | Lists it on the Claude Code page with the elapsed time |
| Runs subagents | Lists each one under the session with the tool it is using; the session shows *waiting on N agents* until they are done |
| Finishes a task of 10 seconds or more | Shows a green peek for 5 seconds, with a sound, once per task, subagents included |
| Asks for permission | Shows what it wants to do with Allow, Always allow and Deny, in a peek and on the Claude Code page, until you or the terminal answer |
| Needs your input otherwise (a question) | Shows an amber peek until Claude continues, or you click or dismiss it |
| Ends | Marks it as closed |

Peeks are skipped when that session's terminal is already in front, and wait while a fullscreen app, a presentation or Do Not Disturb is on, or the PC is locked. While the island is open, updates appear as a one-line banner instead. Sounds can be turned off in Settings.

Peeks show the project folder name, the status and the tool name, and for a permission prompt what Claude asks to do (the command, the file and its change, or the address); never your prompts or Claude's replies. Allow is offered only when the island shows the whole request: a command too wide for the peek opens in full on the Claude Code page first, line breaks are marked, and a request too long to show can only be denied there. *Always allow* says exactly which rule it adds and where Claude keeps it (this session, this project, or every project). Turn Claude Code off before uninstalling, so Claude Code is not left with hooks and a status line that point to a removed program.

## Known limitations

- The island does not appear in screen sharing, screenshots or recordings, with either background. Glass needs this to blur what is behind it, and it keeps song titles and Claude Code prompts out of your meetings.
- The island's window stays above fullscreen apps, fully transparent and click-through while closed, so it can open over them. Exclusive-fullscreen games are not overlaid.
- Tested on single-display setups only.
- The camera and mic dot is tested with the Windows Camera app and Google Meet in Chrome; other apps that use the camera and microphone through Windows should show the same way.
- Apps that don't use Windows' media controls don't appear, and apps that publish no timeline show no progress bar or seeking.
- Spotify tells Windows only a song's first artist, so only that artist is shown and linked. Artists that [MusicBrainz](https://musicbrainz.org) doesn't link to Spotify yet, very new ones for example, names several artists share, and artists with more than one Spotify profile open Spotify's search instead of the profile. Clicking the song name of music playing in a browser brings the browser window forward, not the tab.
- The next song, likes and song facts come from a command-line tool that Spotify ships with its desktop app. It is new and undocumented: with an older Spotify, or if Spotify changes it, these parts stay away and the rest works as usual. Tested with the Microsoft Store version of Spotify.
- Switching to a Claude Code session brings its terminal window forward, but not a specific Windows Terminal tab, and not a terminal running as administrator. Claude Code sends no event when a turn is interrupted with Esc, so that session shows as idle after 2 minutes.

## Troubleshooting

island keeps a small timing log at `%APPDATA%\island\island.log`: when it started, slept, woke and was locked, and any open that was slow. If something glitches, such as the island being slow to drop down or a swipe going the wrong way, press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>D</kbd> right away. That marks the moment in the log, along with your last few seconds of swipes, so the log can be attached to an [issue](https://github.com/yatinannam/island/issues).

## Privacy

The only network traffic is the update check: every 6 hours the app asks GitHub for the latest release, and downloads the installer when there is a newer one. No identifiers or usage data are sent, and turning off *Update automatically* in Settings stops it. Otherwise the app reads what Windows' media controls publish (artist links come from a list that ships with the app, so looking one up never leaves your PC), asks your Spotify app for the queue, whether you like the song and its play count while the island is open (through Spotify's own tool; the app itself contacts no one for this), asks Windows which apps are using the camera or microphone right now (it never opens either itself), captures the screen behind the island only to blur it (in memory, never saved), listens to your speakers' output only to move the equalizer bars, and, with Claude Code switched on, receives session events, permission requests and your plan's usage percentages over a local pipe that only your Windows account can write to (and answers permission requests only to an island running as you). With droplet installed, the same pipe takes the name of a Wi-Fi network or Bluetooth device when it connects or disconnects; names are shown, never saved. The timing log holds times and states only, no titles, network or device names, file names or Claude Code text, and stays on your PC. [SECURITY.md](SECURITY.md) lists everything the app accesses and how to report a vulnerability.

## How it works

The app is built on Electron. A main process polls the cursor and opens the island; a single transparent, click-through window draws it on a canvas, including its own glass, since Windows cannot blur behind a non-rectangular window. Two small C# helpers, compiled with the C# compiler that ships with Windows, do what Electron can't: one reads Windows' media sessions and which apps are using the camera and microphone; the other receives Claude Code's hooks (and hands back your answer to a permission prompt) and brings a window to the front (a session's terminal, or the music player when you click the song name). Artist links come from a list built from MusicBrainz data that ships with the app.

```mermaid
flowchart LR
  main["Main process<br/>cursor, windows, tray, stores"] <-- IPC --> island["Island window<br/>canvas glass and pages"]
  smtc["smtc.exe<br/>media sessions, camera and mic use"] <-- "JSON lines" --> main
  ctl["islandctl.exe<br/>Claude Code hooks, window focus"] -- "named pipe" --> main
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) covers the design in detail: the window and input handling, glass rendering, the media bridge and the song and artist links, the equalizer, swiping, the shelf, the Claude Code hooks, the settings file and the IPC channels.

## Build from source

Requires Windows 10 version 2004 or later and [bun](https://bun.sh) 1.3 or later. No .NET SDK or native Node modules are needed.

```powershell
git clone https://github.com/yatinannam/island
cd island
bun install
bun run start        # run in development
bun run dev          # run with the island pinned open
bun run test         # run the tests
bun run artists      # build the artist list (downloads MusicBrainz's 1.7 GB artist dump)
bun run dist         # build the installer into dist\ (builds the artist list if it is missing or 30+ days old)
```

[CONTRIBUTING.md](CONTRIBUTING.md) covers conventions, testing, debugging flags and releases.

## License

[MIT](LICENSE). Artist links use [MusicBrainz](https://musicbrainz.org) data (CC0). Inspired by [Pillar](https://github.com/warpirate/pillar-dynamic-island-for-windows) (MIT) and [notchX](https://github.com/rahozosman/notchX) (ideas only; no code used).
