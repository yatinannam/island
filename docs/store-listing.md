# Microsoft Store submission

What goes into each page of the submission in Partner Center. The package is `dist\island-store-<version>.appx` from `bun run dist:store`.

## Pricing and availability

- **Markets:** all
- **Visibility:** *Private audience* for the first submission. A product that was public can't go back to private, so this has to come first.
- **Price:** Free

## Properties

- **Category:** Utilities & tools
- **Privacy policy:** https://github.com/yatinannam/island/blob/main/PRIVACY.md
- **Website:** https://github.com/yatinannam/island
- **Support:** https://github.com/yatinannam/island/issues

## Age ratings

Answer the questionnaire as a utility. island has no violence, no purchases, no chat between users and no location, and shares nothing.

## Store listing (English)

**Description**

> island lives at the top edge of your screen. Rest the cursor there and a small glass panel springs down with the song that is playing. Move away and it is gone.
>
> Music from any app: play, pause, skip and seek, with artwork and an equalizer that follows the real sound. Click the song name to go to the app that plays it.
>
> A file shelf: drop files on the island, switch to another app or folder, and drag them out again.
>
> A camera and microphone dot: green when an app uses your camera, orange for the microphone.
>
> Optional, for developers: see your Claude Code sessions, get a note when one finishes or needs you, and answer its permission questions from the island. This is off unless you turn it on, and needs Claude Code on your PC.
>
> island follows your light or dark mode, blurs what is behind it like Windows does, and is hidden from screen sharing. It has no account, no ads and no tracking, and it is open source.

**Product features**

- Now playing from any app, with play, pause, skip and seek
- Equalizer that follows the real sound
- File shelf: drop files in, drag them out anywhere
- Camera and microphone in-use dot
- Glass that blurs your desktop, or a solid background
- Hidden from screen sharing, screenshots and recordings
- Claude Code sessions and permission questions (optional)

**Screenshots:** 1536x800, rendered by `scripts/readme-images.js` (see CONTRIBUTING): `store-music`, `store-shelf`, `store-ask`, `store-claude`.

## Submission options

**Why the app needs `runFullTrust`**

> island is a desktop (Electron) app. It needs full trust to show an always-on-top panel at the screen's edge, to read and control the current media session, to accept files dragged from File Explorer, and to bring the app that plays music to the front.

**Notes for certification**

> island has no main window. After starting it, rest the mouse cursor at the center of the top edge of the primary screen: the island opens. Its tray icon (it may be in the ^ menu) opens the settings. Ctrl+Alt+I keeps the island open, and Ctrl+Alt+Q quits it.
>
> The island is excluded from screen capture on purpose, so it does not appear in screenshots or screen recordings. Please look at the screen itself to test it.
>
> To see the music page, play anything in a browser or a music app. No account is needed. "Claude Code" in Settings is optional. It is off by default and can't be turned on when Claude Code is not installed. Turning it on adds hooks to Claude Code's settings file after a backup; turning it off removes them.
