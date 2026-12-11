# Free Signing Through the Microsoft Store Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People with Smart App Control (SAC) on can install and run island, at no cost to Yatin or to them.

**Architecture:** The same code is also packaged as an `.appx` for the Microsoft Store, which signs it for free. A small module, `edition.js`, holds the few places where the Store build must differ. The GitHub installer stays as it is for everyone who already uses it.

**Tech Stack:** Electron 45, electron-builder 26.18 `appx` target (it has no `msix` target), Node built-ins only.

**Spec:** none; the decisions and evidence are below.

## Why the Store

| Route | Cost | Verdict |
|---|---|---|
| Microsoft Store | Free account for individuals; Microsoft re-signs the package | **Chosen.** No reputation requirement found. |
| SignPath Foundation | Free | Later. It wants "a certain verifiable reputation" for programs (the repo has 1 star, about 40 downloads, and is 5 weeks old), needs CI builds and MFA, and won't sign Electron's own DLLs. |
| Azure Artifact Signing, Certum, OV | Paid | Out. |
| Self-signed | Free | Useless: SAC needs a CA in Microsoft's Trusted Root Program. |

SAC asks Microsoft's cloud about each binary. With no confident answer, it needs a signature from a trusted CA. All of island's own binaries and five of Electron's DLLs are unsigned (checked 2026-12-10).

**Not proven yet:** Microsoft's SAC pages don't say outright that Store packages pass. Task 5 proves it on a PC with SAC on before anything is public.

## What changes in the Store build

| Area | GitHub build | Store build | Why |
|---|---|---|---|
| Updates | `updater.js` | Off, card hidden | The Store updates it |
| Start with Windows | Run key | Startup task, off by default; the row opens `ms-settings:startupapps` | HKCU writes are private to the package |
| Always show icon | Writes `IsPromoted` | Row hidden | Same, and Store policy 10.2.8 wants supported methods only |
| Tray GUID | From the exe path | Fixed | The package path is expected to change with each version |
| Claude Code hooks | `resources\islandctl.exe` | Alias `%LOCALAPPDATA%\Microsoft\WindowsApps\islandctl.exe` | Same: hooks must survive updates |

## Global Constraints

- No step may cost money or ask for a credit or debit card, not even for verification.
- bun only, never npm. No new dependencies.
- `bun run dist` and the GitHub build must behave exactly as before.
- Store detection is `process.windowsStore === true`, read only in `edition.js`.
- No Apple marks ("Dynamic Island", "Mac") in the Store listing or the package description.
- Never write to Yatin's `~/.claude/settings.json`; test hooks with a scratch `CLAUDE_CONFIG_DIR`.
- Quit the installed island before running a packaged copy, and start it again afterwards.
- Only Yatin signs up, accepts agreements, reserves the name and presses Submit.
- Small commits to `main`; push only when Yatin says so.

## Review Focus

1. Someone has both builds installed: one island runs (shared lock), and the Claude Code switch reports the other copy instead of adding a second set of hooks (Task 1 step 4, Task 2 test 3).
2. A Store update changes the package path: hooks and the tray icon still work (Task 2 tests 1 and 2).
3. The user turned the `islandctl.exe` alias off in Windows settings: connecting says so instead of writing a dead path (Task 2 test 4).
4. A first Store start with no `%APPDATA%\island`: settings, shelf and log are created and survive a restart (Task 1 step 4).
5. The Store build is started at sign-in without `--login`: no settings flyout opens (Task 1 step 4).

---

### Task 1: Prove that a packaged island works (go / no-go)

Throwaway work in the scratchpad, nothing committed except the results. Developer Mode is already on, so an unsigned package folder can be registered locally.

- [x] **Step 1:** Build an appx from a scratch copy of the config (`electron-builder --win appx -c.directories.output=<scratch>`), with an extensions file that declares the `islandctl.exe` alias (`Executable="app\resources\islandctl.exe"`) and a startup task with `Enabled="false"`.
- [x] **Step 2:** Unpack it and run `Add-AppxPackage -Register <scratch>\AppxManifest.xml`. Expected: island is in the Start menu.
- [x] **Step 3:** Time `islandctl.exe hook` through the alias, 20 runs. Expected: exit code 0 and under 150 ms on average (about 52 ms today). Then run a real `claude -p` with scratch settings that point at the alias. Expected: the session shows on the page, and Allow works from the island.
- [x] **Step 4:** Check each of these and write down pass or fail: hover opens; glass blurs; hidden from capture (`0x11`); media state and play/pause; equalizer; file drop in and drag out; tray icon; flyout; hotkeys; camera/mic dot; song-name click; settings survive a restart; sign-in start opens no flyout; only one island runs next to the installed one.
- [x] **Step 5:** Remove the package (`Remove-AppxPackage`), restart the installed island, and add a results table to this file. Commit.

**Stop and ask Yatin** if hooks don't work through the alias, or if glass, media or drag and drop fail.

**Result (2026-12-11, 0.8.4, unsigned package registered in Developer Mode): GO.**

| Check | Result |
|---|---|
| Builds and registers; `process.windowsStore` is true | Pass |
| Hook through the alias, 20 runs | Pass: 88 ms average, 75 median, 341 max, exit 0 (direct: 47 ms) |
| Real `claude -p`: session listed, Allow from the island, file written | Pass |
| Status line form `islandctl.exe status --tee` in Git Bash | Pass |
| Hover opens (cursor position simulated), glass, hidden from capture (`0x11`) | Pass |
| Media state, play/pause, live equalizer (quiet test tone) | Pass |
| File drop (synthetic drag with a real path) | Pass |
| Hotkeys register, camera/mic watcher starts, `islandctl state` | Pass |
| Settings and shelf survive a restart | Pass; new profiles land in `%LOCALAPPDATA%\Packages\<family>\LocalCache\Roaming` |
| Plain start opens no flyout | Pass |
| Started next to the installed copy | Pass: one island |
| *Always show icon* | Doesn't work, as expected: the write stays private to the package, but island reads it back as done. Hide it (Task 2). |
| Update card | Still active, as expected (Task 2) |

An existing `%APPDATA%\island\settings.json` is edited in place by the package, so both builds share it when the GitHub build was there first.

Not tested: dragging a file out with a real mouse, the flyout by eye, a song-name click, the camera and mic dots in real use, a real sign-in start, anything with SAC on.

### Task 2: `edition.js` and its wiring

**Files:**
- Create: `edition.js`, `test/edition.test.js`
- Modify: `main.js` (112-113, 125, 532-551, 720, 746, 943-951), `settings.html` (startup, icon and update rows), `package.json` (`build.files`)

**Interfaces:**
- Produces:
  - `isStore() -> boolean`
  - `trayGuid(execPath: string, store: boolean) -> string`
  - `hookExe(ctlPath: string, store: boolean, localAppData: string) -> string`
  - `aliasReady(file: string) -> boolean`
  - `settingsPayload().store: boolean`

- [x] **Step 1:** Write the failing tests:
  1. `trayGuid` with `store = false` equals today's value for the same path (pin one literal); with `store = true` two different paths give the same GUID.
  2. `hookExe(p, false, l) === p`; `hookExe(p, true, 'C:\\L') === 'C:\\L\\Microsoft\\WindowsApps\\islandctl.exe'`.
  3. With hooks connected to the GitHub path, `claudeHooks.status(<alias path>) === 'other'`, and after `connect` there is one set of hooks.
  4. `aliasReady` is `false` for a missing file. Use `fs.lstatSync`: `statSync` can fail on an alias.
- [x] **Step 2:** Run `bun run test`. Expected: the new tests fail.
- [x] **Step 3:** Implement `edition.js`. Wire it in: `UPDATES` is false in the Store build; hooks use `hookExe`, while main keeps running `resources\islandctl.exe` itself; `setPromoted` and `upgradeLoginItem` are skipped; `start-with-windows-*` opens `ms-settings:startupapps`.
- [x] **Step 4:** In `settings.html`, `store` hides the update rows and the icon row, and shows an *Open* button instead of the Start with Windows switch. If the alias is off, the Claude Code row says: `Turn on islandctl.exe in Windows Settings > App execution aliases.`
- [x] **Step 5:** Run `bun run test`, then render the flyout offscreen with `store` true and false. Expected: all tests pass, and the GitHub flyout is unchanged.
- [x] **Step 6:** Commit.

### Task 3: Store package

**Files:**
- Create: `build/store-extensions.xml` (from Task 1), `scripts/store-images.js`
- Modify: `package.json` (`build.appx`, script `dist:store`), `CONTRIBUTING.md`

- [x] **Step 1:** `store-images.js` draws the tiles with `renderApp` from `icon.js` into `build/appx/`: StoreLogo 50x50, Square44x44Logo, Square150x150Logo, Wide310x150Logo.
- [x] **Step 2:** Add `build.appx`: `applicationId: "island"`, `customExtensionsPath`, and `identityName`, `publisher`, `publisherDisplayName` and `displayName` copied exactly from Partner Center (Task 4).
- [x] **Step 3:** `bun run dist:store` writes `dist\island-store-<version>.appx`. Register it as in Task 1 and repeat Task 1 steps 3 and 4 on the final build.
- [x] **Step 4:** Run `bun run dist`. Expected: the same installer name and contents as before, plus `edition.js`.
- [x] **Step 5:** Commit.

**Done 2026-12-11. Differences from the plan, and what came up:**
- The extensions file is `store/extensions.xml`: `build/` is git-ignored.
- The fixed tray GUID was tested first with a package at two paths: the icon appears at both, and Windows keeps one entry for it.
- **Found while testing:** images dragged in from a browser were stored at a path other apps can't see (Windows redirects it inside a package). `shelf.js` now keeps the real path (`test/shelf.test.js`).
- The identity fields are placeholders until Task 4. After changing them, build again and repeat a short check.
- Checked on the final package: hidden from capture, a browser-style drop visible to other apps and deleted on Clear, a real `claude -p` question allowed from the island. The GitHub flyout is pixel-identical to before.

### Task 4: Account, name and listing

**Yatin:**
- [ ] Sign up at https://storedeveloper.microsoft.com (*Get started for free* > *Individual developer*) with a personal Microsoft account. This is the only entry to the free flow; Partner Center, Xbox and Visual Studio links lead to the old one, which charged $19. It asks for a government ID and a selfie, and no card. If any page asks for money or a card, stop.
- [ ] Reserve a name. `island` may be taken, and names must be unique. Send Claude the Product identity page (identity name, publisher, display name).

**Claude:**
- [x] Write `PRIVACY.md` from SECURITY.md (the Store requires a privacy policy): what is read, that the island sends nothing, that the screen and audio stay in memory.
- [x] Write the listing in `docs/store-listing.md`: description, the reason for `runFullTrust`, notes for the reviewer (hover the top edge; the island is hidden from screenshots by design), and screenshots from `scripts/readme-images.js`.
- [x] Commit.

### Task 5: Private test on a PC with SAC on (go / no-go)

- [ ] **Yatin:** Submit with *Private audience* visibility, limited to the Microsoft accounts of the friends who were blocked. This must come first: a product that was public can't go back to private.
- [ ] **Friend:** In Windows Security, confirm Smart App Control is *On*. Install from the private link, play a song, open Settings, and leave it for a day.
- [ ] **Friend:** In Event Viewer > CodeIntegrity > Operational, look for event 3077 that names island. Expected: none.

If SAC still blocks it, don't publish. Apply to SignPath, and say in the README that island doesn't run with SAC on.

### Task 6: Publish

- [ ] **Yatin:** Switch the product to public.
- [ ] **Claude:** In the README, put the Store link first under Install, and say that Smart App Control blocks the GitHub installer. Update `docs/ARCHITECTURE.md`, `SECURITY.md` and `CLAUDE.md`. Commit.
- [ ] Every later release gets both `bun run dist` and `bun run dist:store`.

## Later: SignPath

Apply when the repo has visible users. It would also sign the GitHub installer, which the Store route does not.
