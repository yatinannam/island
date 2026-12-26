# Privacy policy

*Last updated: 2026-12-25. Applies to island for Windows, from the Microsoft Store and from GitHub.*

**island collects no personal information.** It has no accounts, no analytics, no advertising and no server of its own. What it reads stays on your PC.

## What island reads, and why

| What | Why | Kept? |
|---|---|---|
| The song that is playing: title, artist, artwork, position, and which app plays it | To show it and control it | No, only in memory |
| With Spotify, while the island is open: the next songs in your queue, whether you like the playing song, and its play count and year. island asks your own Spotify app, through a tool Spotify installs with it | To show the next song, the heart and the song facts | No, only in memory |
| The part of the screen behind the island, while it is open with the glass background | To blur it into the glass | No, only in memory, never saved |
| The sound your PC plays, while the island is open and something plays | To move the equalizer bars | No, never recorded. The microphone is never opened |
| Which apps use the camera or microphone right now | To show the camera and mic dot | No. island never opens the camera or microphone itself |
| Files you drop on the shelf | To show them and let you drag them out again | Their locations are kept on your PC until you remove them. Images dragged from a browser are stored in island's own folder and deleted when you clear them |
| Claude Code sessions, only if you turn *Claude Code* on: project folder names, status, tool names, permission questions and your plan's usage percentages | To show your sessions and let you answer questions | No, only in memory |
| With droplet, a separate Control Center app, installed: the name of a Wi-Fi network or Bluetooth device when it connects or disconnects, sent by droplet | To show it for a few seconds. You can turn this off in Settings | No, only in memory |

Your settings, the shelf list and a small log of times (no titles, file names, network or device names, or Claude Code text) are stored on your PC.

## What leaves your PC

- **From the Microsoft Store:** nothing is sent by island. The Store installs and updates it under [Microsoft's privacy statement](https://privacy.microsoft.com/privacystatement).
- **From GitHub:** island asks GitHub for the latest version every few hours and downloads updates from there. GitHub sees this like any download, under [GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement). Turn off *Update automatically* to stop it.
- **When you click *Install* on the Control Center tab**, island opens droplet's download page on GitHub in your browser.
- **When you click an artist's name** while Spotify plays, island opens that artist in your Spotify app.

## Changes to other apps

If you turn *Claude Code* on, island adds its hooks to Claude Code's own settings file, after making a backup. Turning it off removes them. Nothing is changed unless you do this.

With Spotify, double-clicking the cover adds the song to your Liked Songs or takes it out, and clicking a later song on Next moves it to the front of your queue and plays it. island does neither on its own.

## Removing your data

Uninstalling the Microsoft Store version removes its data. For the GitHub version, also delete `%APPDATA%\island`. Turn *Claude Code* off before you uninstall, so that its hooks are removed.

## Questions

Open an issue at https://github.com/yatinannam/island/issues. For a security problem, use [private reporting](https://github.com/yatinannam/island/security/advisories/new) instead.

Every detail of what island accesses is in [SECURITY.md](SECURITY.md).
