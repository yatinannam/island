# Answer Claude Code from the island, and Claude usage: design

2026-11-30. Chosen by Yatin from a clickable demo (https://claude.ai/artifact/WeAMscc4B8HpGaEXapbjh6): "both are gud, loved it"; the usage line's place (bottom or header) is a setting. Calls marked *(my call)* are Claude's.

## Dropped in the same conversation (keep dropped)

Mic mute, screenshots on the shelf, CPU trimming, settings tweaks, volume indicator, timer, code signing, notes page.

## Verified before designing (2026-11-30, Claude Code in Yatin's install)

- **A PermissionRequest hook can answer.** In `claude -p` with a hook that waits 3 s:
  - Printing `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` ran the command.
  - `"behavior":"deny","message":...` blocked it, and Claude was told.
  - No output: the headless run treated it as denied.
- **The payload carries:** `session_id`, `cwd`, `tool_name`, `tool_input` (Bash: `command`, `description`) and `permission_suggestions`. That one was `[{type:"addDirectories", directories:[cwd], destination:"session"}]`, not always a rule.
- **Interactive:** Claude shows its terminal question **at the same time** as a hook that is still running. Yatin answered Yes in the terminal 3 s into a hook told to wait 20 s, and the command ran at once. Whichever answers first wins.
- **Usage:** Claude Code hands `rate_limits.five_hour` / `seven_day` (`used_percentage`, `resets_at` epoch s) only to its status line command, never to hooks (docs). Yatin's own status line already prints them.

## 1. Answer permission prompts

- **Hook.** The PermissionRequest hook becomes `islandctl.exe ask`, synchronous (no `async`), `timeout: 600`. It sends the question to the island over the existing pipe and keeps the connection open. It prints the island's answer as the decision JSON, or nothing.
- **Island not running:** the pipe connect fails, it exits at once, and the terminal question stands.
- **Answered in the terminal:** Claude stops the hook, the connection closes, and the island drops the question.
- **The question sent:**
  - `act`, what is asked:
    - Bash: `command`;
    - Edit/Write/MultiEdit/NotebookEdit: the file path;
    - WebFetch: `url`;
    - WebSearch: `query`;
    - else the first string field.
    - At most 300 characters, newlines shown as spaces.
  - `desc`: Bash's description.
  - `always`: a label for the "always" answer, from the first `permission_suggestions` entry:
    - `addRules` gives `Tool(rule)`;
    - `addDirectories` gives "this folder";
    - `setMode` gives the mode.
    - Without a suggestion there is no Always button.
  - islandctl keeps that suggestion and returns it as `updatedPermissions` for "always".
- **Answers:** `allow`, `always`, `deny`.
  - Deny's message to Claude: "Denied from the island."
- **Privacy change:** the command, path or URL now reaches the island, over the same per-user local pipe. Today only the tool name does. SECURITY and README say so.
- **When it shows.** The existing rule stays: a needs-you peek comes with Claude's `permission_prompt` notification, about 6 s after the question. Someone at the terminal answers there first, and nothing drops down. *(My call: keeps today's timing; the peek then carries the question instead of only "needs you".)* With the island open, the question is on the Claude Code page at once.
- **Peek (closed island):**
  - 360x118 instead of 300x40.
  - Top line: amber icon, the session, `› agent` for a subagent, "asks to run/edit/open/use", **n of N** when several wait, and **Terminal ↗**.
  - Then the command in a mono chip, then the buttons Deny, Always allow (only if Claude offered one), Allow.
  - Oldest question first. Answering shows the result pill (✓ Allowed / ✓ Always allowed / ✕ Denied) for 1 s, then the next question, or the peek ends.
- **Page (open island):**
  - Every row with a question shows the amber icon, and the header counts them.
  - One row is unfolded with its chip and buttons, the oldest by default; clicking another amber row unfolds that one instead.
  - After an answer, the next waiting row unfolds. The go arrow still jumps to the terminal.
- **Subagents:** a question from inside a subagent (`agent_id` set) belongs to that agent's line ("island › Explore").

## 2. Usage on the Claude Code page

- **Status line wrapper.** Connecting Claude Code also sets `statusLine.command` to `"<islandctl, forward slashes>" status --tee | (` + newline + the previous command + newline + `)` when there was one. Claude runs status line commands in bash, as Yatin's own bash one-liner shows.
- **What `status` does:** it reads the JSON, sends `five`/`week` (percent and reset time) to the pipe, then writes the same input to stdout for the previous command.
- **No previous status line:** the command is `"<islandctl>" status`, with no output, so no status line appears, as before.
- **Disconnecting** restores the previous command exactly, or removes `statusLine` if there was none.
- **A status line the user changed since** (no longer ours) is left alone.
- **Display:**
  - A quiet line at the bottom of the Claude Code page: `5-hour ▬ 42%   Week ▬ 18%`, the page's list ending above it.
  - Orange from 80 %. At 100 % the 5-hour side becomes "5-hour limit reached · back at 7:10 pm" in red.
  - Hovering shows both reset times.
- **Setting:** *Usage* in the Claude Code card, **Bottom line** (default) or **In the header** (short `5h ▬ 42%  Wk ▬ 18%`; "Limit · 7:10 pm").
- **"Claude Code" never wraps:** the title is `flex: none, nowrap`, and only the summary shortens with "…".
- **Hidden when:** no data yet, a plan without limits, or a window past its `resets_at`.

## Connection and upgrade

- **Ownership:** an `ask` entry counts as ours, like `hook`.
- **Status `on`:** all events present, PermissionRequest as `ask`, and the status line ours.
- **Upgrade:** a connection from 0.7 and before (all ours, PermissionRequest as `hook`, no wrapper) is upgraded on start, as 0.5.0 added SubagentStart. Claude can't write Yatin's Claude settings itself; the island app does it at runtime.

## Cost

- **Ask:** nothing while Claude isn't asking.
- **Usage:** one islandctl run per status line refresh (Claude Code throttles those), which sends a small line to the pipe.

## Not covered

- Answering Claude's question prompts (`elicitation_dialog`, `AskUserQuestion`); permission prompts only.
- MCP tool prompts show the tool name and the first string argument.

## Test plan

- **Unit:** islandctl `ask` against a fake pipe server (allow, always with the suggestion passed back, deny, connection closed, no server) and `status` (tee output byte-identical, values sent). claude-hooks: the status line wrap and unwrap round trip, `ask` ownership, the 0.7 upgrade. Hub: the question queue, answer and cancel on close, usage validation.
- **Real Claude Code, scratch config:** `claude -p` with island's `ask` hook answered from the dev island over CDP: allow, always, deny.
- **Interactive, with Yatin:** a question shows on the island and is answered there; answering in the terminal clears the island.
- **Status line:** Yatin's real one keeps printing the same text.
