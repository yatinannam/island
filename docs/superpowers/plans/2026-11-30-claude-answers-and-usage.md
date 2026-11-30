# Answer Claude Code from the island, and Claude usage: plan

**Spec:** `docs/superpowers/specs/2026-11-30-claude-answers-and-usage-design.md`
**Execution:** tasks 1 and 2 by subagents in parallel (separate files), tasks 3-6 inline; one review at the end.

## Global constraints

- `activity/islandctl.cs` is C# 5: no `$""`, no `?.`, no `nameof`, no expression-bodied members, no `out var`. It is compiled by `build()` in `activity/helper.js` with the in-box csc.exe (`/target:winexe`).
- No new npm dependencies. Use bun, never npm.
- Never write to the real `~/.claude/settings.json` in tests; use a temp `CLAUDE_CONFIG_DIR`.
- The pipe stays the per-user `\\.\pipe\island-<user>` (`pipeName()` in `activity/hub.js`).
- No titles, commands, paths or URLs in `island.log`.

## Interfaces (shared by every task)

**islandctl → hub, one JSON line per connection (existing fields kept):**

```
{"v":1,"src":"claude","event":"PermissionRequest","session":..,"cwd":..,"tool":..,"agent":..,"agentId":..,"pid":..,"hwnd":..,"t":..,
 "ask":"<16 hex>","act":"<=300 chars","desc":"<=200 chars","always":"<=120 chars or empty"}
{"v":1,"src":"claude","event":"Usage","session":..,"five":{"p":42.5,"r":1796000000},"week":{"p":18,"r":1796500000},"t":..}
```

- The `ask`, `act`, `desc` and `always` fields appear only on a PermissionRequest sent by `islandctl ask`.
- `five` and `week` are present only when Claude Code sent them: `p` is the percent used (0-100), `r` the reset time in Unix seconds.

**hub → islandctl `ask`, on the same connection:** `{"id":"<ask id>","answer":"allow"|"always"|"deny"}\n`. The hub closes the connection without a reply to cancel.

**islandctl stdout for Claude Code:**

- allow: `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`
- always: the same, plus `"updatedPermissions":[<first permission_suggestions entry, verbatim>]`
- deny: `{"behavior":"deny","message":"Denied from the island."}`
- otherwise nothing, and exit 0.

## Task 1: islandctl `ask` and `status` (subagent)

**Files:** `activity/islandctl.cs`, `activity/helper.js` (add `/r:System.Web.Extensions.dll` if `JavaScriptSerializer` is used), `test/islandctl.test.js`.

- **`ask`:** read stdin; build the PermissionRequest line as `hook` does, plus `ask`/`act`/`desc`/`always`; connect to the pipe (1 s timeout); write the line; read lines until one has the same `id`; print the decision; exit 0. On a connect failure, a closed pipe or a bad reply, print nothing.
- **`status [--tee]`:** read stdin as bytes; send the Usage line (300 ms connect timeout, best effort, never blocks Claude's status line); with `--tee`, write the input bytes to stdout unchanged.
- **Tests:** a fake pipe server in Node (`net.createServer` on a test pipe name passed through an env var `ISLAND_PIPE`, honored by islandctl). Cover:
  - **`ask`:** allow, always (the suggestion comes back verbatim), deny, server closes, no server (prints nothing, quickly);
  - **the message:** `act` for Bash, Edit, WebFetch and an unknown tool; the `always` label for addRules, addDirectories and setMode;
  - **`status`:** the tee output is byte-identical; the five and week values; a missing `rate_limits`.

## Task 2: claude-hooks: `ask` entry and status line wrapper (subagent)

**Files:** `activity/claude-hooks.js`, `test/claude-hooks.test.js`.

- **PermissionRequest entry:** `{ type: 'command', command: exe, args: ['ask'], timeout: 600 }`, with no `async`. The other events are unchanged.
- **Ownership:** `isOurs` accepts `args[0]` of `hook` or `ask`.
- **Status line:**
  - `wrapStatusLine(exe, prev)` returns `{...prev, type:'command', command}`. The command is `"<exe with forward slashes>" status --tee | (\n<prev.command>\n)` when `prev.command` is a non-empty string, else `"<exe>" status`.
  - `unwrapStatusLine(statusLine)` returns `{ ours, prev }`, where `prev` is the original object (command restored) or `null`.
  - Ours means the command starts with `"<some path ending islandctl.exe>" status`.
- **Connect and disconnect:**
  - `connect(exe)` writes the hooks and the wrapper. An existing wrapper is first unwrapped to the original, so it never wraps twice.
  - `disconnect()` removes the hooks and restores the original status line exactly, or deletes `statusLine` if there was none.
  - A status line that isn't ours is left alone on disconnect.
- **`status(exe)`:** `on` only with every event, PermissionRequest as `ask`, and the status line ours pointing at `exe`. Otherwise it's `partial`, `other` or `off` as today.
- **`upgrade(exe)`:** when every hook is ours and points at `exe`, and anything is missing (SubagentStart, the `ask` args, or the wrapper), call `connect(exe)`.
- **Tests:**
  - a byte-identical round trip of a settings file with Yatin's kind of status line (a long bash one-liner with quotes);
  - no status line before;
  - upgrading a 0.7-style connection;
  - a user status line changed after connecting is left alone;
  - never wrapping twice.

## Task 3: hub (inline)

**File:** `activity/hub.js`, plus `test/hub.test.js`.

- **Lines and sockets:** `onLine(line, sock)` keeps the socket of an `ask` line.
- **Questions:** `questions` is a Map from id to `{ id, sock, session, agentId, agent, tool, act, desc, always, at }`.
  - It is removed on the socket's close or error.
  - It is also removed, with the socket closed, on a later PostToolUse, PostToolUseFailure, PermissionDenied, UserPromptSubmit or Stop of the same session and agent.
- **`answer(id, answer)`:** writes the reply line, ends the socket and drops the question.
- **Usage:** `Usage` lines keep `usage = { five, week, at }` after validation (`p` in 0-150, `r` a plausible epoch).
- **Payload:** the activity payload gains `questions` (without sockets, oldest first) and `usage`. The existing PermissionRequest rules still run for `ask` lines.

## Task 4: main, preload, settings (inline)

- **IPC:** `activity-answer` (id, answer) calls `hub.answer`. Preload exposes `activityAnswer(id, a)`.
- **Peek size:** the peek hit rect is 360x118 while a peek carries a question, otherwise 300x40.
- **Setting:** `claudeUsagePos`, `'bottom'` (default) or `'header'`, in `settings.js`. The flyout shows a segmented *Usage* row in the Claude Code card when Claude Code is on.

## Task 5: renderer (inline)

**Files:** `activity-view.js`, `island.html`.

- **Peek:** the ask layout with the queue counter, the result pill, then the next question.
- **Page:** the accordion described in the spec.
- **Usage:** the bottom line or header meters with a tooltip. The "Claude Code" title is `nowrap`.

## Task 6: real checks, docs, release

- **Real runs:** `claude -p` with island's hooks in a scratch config against the dev island (answer over CDP). Then Yatin's interactive check, and a check that his status line text is unchanged.
- **Docs:** README, SECURITY (the command text now reaches the island), ARCHITECTURE, CONTRIBUTING, CLAUDE.md.
- **Release:** version 0.8.0; Yatin installs and publishes.
