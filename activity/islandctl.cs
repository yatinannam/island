// islandctl.exe: the island's small Windows helper for live activities.
//
// Built like media/smtc.exe, with the C# compiler that ships with Windows
// (.NET Framework 4.x csc.exe), so no SDK is needed. C# 5 only: no $"", no ?.
// A GUI-subsystem exe (/target:winexe), so it never flashes a console window.
//
//   islandctl hook          Claude Code command hook. Reads the hook JSON on
//                           stdin and passes a short event to the running island
//                           over a named pipe only this Windows user can write to.
//                           Prints nothing, always exits 0, gives up at once when
//                           the island is not running: it must never slow down or
//                           break Claude Code.
//   islandctl probe         Like hook, but prints the event instead of sending it.
//   islandctl ask           Claude Code PermissionRequest hook, run synchronously:
//                           sends the question to the island, waits on the same
//                           connection for its answer and prints it as the hook's
//                           decision. Prints nothing (Claude's own prompt stands)
//                           when the island is not running or does not answer.
//   islandctl status [--tee] Claude Code status line command: passes the plan's
//                           usage (5-hour and weekly limits) to the island; with
//                           --tee, writes its input to stdout unchanged for the
//                           user's own status line command after it.
//   islandctl state         Prints {"quns":N,"fg":H,"fgRoot":H}: the shell's
//                           notification state (fullscreen app, presentation, quiet
//                           time) and the foreground window.
//   islandctl focus <hwnd>  Brings that window to the front. Prints ok | failed.
//   islandctl activate <id> Brings the front-most window of the app with that
//                           AppUserModelID (the media app id Windows reports) to
//                           the front, restored. Prints ok | failed, or launched
//                           when a packaged app had no window and was started,
//                           or none.
//   islandctl running <exe> Whether a program with that exe name (no path, no
//                           .exe) runs in this Windows session. Prints yes | no.
//   islandctl borderless    Microsoft Store build: asks Windows to let island
//                           capture the screen (the glass) without the colored
//                           border. Prints Windows' answer (Allowed, DeniedByUser,
//                           DeniedBySystem, NotDeclaredByApp, UserPromptRequired),
//                           timeout, failed, or unsupported (no such API: Windows 10).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;

static class IslandCtl {
  static int Main(string[] args) {
    string cmd = args.Length > 0 ? args[0] : "";
    try {
      if (cmd == "hook") Hook(false);
      else if (cmd == "probe") Hook(true);
      else if (cmd == "ask") Ask();
      else if (cmd == "status") Status(Array.IndexOf(args, "--tee") > 0);
      else if (cmd == "state") Print(State());
      else if (cmd == "focus" && args.Length > 1) Print(Focus(new IntPtr(long.Parse(args[1]))) ? "ok" : "failed");
      else if (cmd == "activate" && args.Length > 1) Print(Activate(args[1]));
      else if (cmd == "running" && args.Length > 1) Print(Running(args[1]) ? "yes" : "no");
      else if (cmd == "borderless") Print(Borderless());
    } catch (Exception) {
      // Never fail the caller.
    }
    return 0;
  }

  static void Print(string s) {
    using (var o = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) o.Write(s);
  }

  // This session only: another Windows user signed in at the same time may run it too.
  static bool Running(string name) {
    int session;
    using (var me = Process.GetCurrentProcess()) session = me.SessionId;
    bool found = false;
    foreach (var p in Process.GetProcessesByName(name)) {
      using (p) {
        try { if (p.SessionId == session) found = true; }
        catch (InvalidOperationException) { } // ended meanwhile
      }
    }
    return found;
  }

  // ---- hook ------------------------------------------------------------------

  // `prompt` is read only to tell a subagent's report-back from a typed
  // prompt; its text is never forwarded.
  static readonly HashSet<string> Wanted = new HashSet<string> {
    "hook_event_name", "session_id", "cwd", "notification_type", "message", "tool_name", "reason", "agent_type",
    "agent_id", "prompt",
  };
  const string ReportBack = "<task-notification>";

  static void Hook(bool probe) {
    // Read all of stdin first (Claude Code writes the whole JSON, which can be
    // large for PostToolUse) and before touching consoles below.
    string input = ReadInput();
    uint claudePid;
    string line = HookLine(input, TopLevelStrings(input, Wanted), null, out claudePid);
    if (line == null) return;
    if (probe) Print(line + "\n");
    else Send(PipeName(), line, 900);
  }

  static string ReadInput() {
    using (var r = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false))) return r.ReadToEnd();
  }

  static long NowMs() {
    return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
  }

  // The event line for the island, or null when the input is not a hook event.
  // extra: more fields (each starting with a comma) added before pid/hwnd.
  static string HookLine(string input, Dictionary<string, string> f, string extra, out uint claudePid) {
    claudePid = 0;
    string evt = Get(f, "hook_event_name");
    string session = Get(f, "session_id");
    if (evt.Length == 0 || session.Length == 0) return null;

    claudePid = ClaudePid();
    IntPtr hwnd = claudePid != 0 ? TerminalWindow(claudePid) : IntPtr.Zero;

    var sb = new StringBuilder();
    sb.Append("{\"v\":1,\"src\":\"claude\"");
    Field(sb, "event", evt, 40);
    Field(sb, "session", session, 100);
    Field(sb, "cwd", Get(f, "cwd"), 500);
    Field(sb, "ntype", Get(f, "notification_type"), 60);
    Field(sb, "message", Get(f, "message"), 300);
    Field(sb, "tool", Get(f, "tool_name"), 80);
    Field(sb, "reason", Get(f, "reason"), 60);
    Field(sb, "agent", Get(f, "agent_type"), 80);
    // Events fired inside a subagent carry its id; the main agent's do not.
    Field(sb, "agentId", Get(f, "agent_id"), 40);
    if (Get(f, "prompt").StartsWith(ReportBack, StringComparison.Ordinal)) sb.Append(",\"notif\":1");
    // Stop: the subagents still running in the background (the session waits for them).
    if (evt == "Stop") {
      string tasks = TopLevelRaw(input, "background_tasks");
      if (tasks != null) {
        sb.Append(",\"bgAgents\":[");
        var ids = RunningSubagents(tasks);
        for (int n = 0; n < ids.Count && n < 20; n++) {
          if (n > 0) sb.Append(',');
          JsonString(sb, ids[n], 100);
        }
        sb.Append(']');
      }
    }
    if (extra != null) sb.Append(extra);
    sb.Append(",\"pid\":").Append(claudePid);
    sb.Append(",\"hwnd\":").Append(hwnd.ToInt64());
    sb.Append(",\"t\":").Append(NowMs());
    sb.Append("}");
    return sb.ToString();
  }

  // ---- ask ---------------------------------------------------------------------

  static void Ask() {
    string input = ReadInput();
    var f = TopLevelStrings(input, Wanted);
    uint claudePid;
    if (Get(f, "hook_event_name") != "PermissionRequest") {
      // Not a permission question (a wrong hook entry): report it like hook does.
      string plain = HookLine(input, f, null, out claudePid);
      if (plain != null) Send(PipeName(), plain, 900);
      return;
    }

    string toolInput = TopLevelRaw(input, "tool_input");
    string suggestion = FirstItem(TopLevelRaw(input, "permission_suggestions"));
    string always = AlwaysLabel(suggestion);
    string id = NewId();
    var extra = new StringBuilder();
    extra.Append(",\"ask\":\"").Append(id).Append('"');
    // The real text, line breaks and all: the island shows them (never joined
    // into one line, which could make two commands read as one). Longer than
    // MaxAct is marked cut, and the island then offers no Allow for it.
    string what = What(Get(f, "tool_name"), toolInput);
    bool cut = what.Length > MaxAct;
    extra.Append(",\"act\":");
    JsonString(extra, what, MaxAct);
    if (cut) extra.Append(",\"cut\":1");
    extra.Append(",\"desc\":");
    JsonString(extra, OneLine(toolInput == null ? "" : Get(TopLevelStrings(toolInput, new HashSet<string> { "description" }), "description")), 200);
    extra.Append(",\"always\":");
    JsonString(extra, always, MaxAlways);

    string line = HookLine(input, f, extra.ToString(), out claudePid);
    if (line == null) return;

    IntPtr h = OpenPipe(PipeName(), GENERIC_READ | GENERIC_WRITE, 1000);
    if (h == INVALID_HANDLE) return;
    try {
      if (!OwnServer(h)) return;
      ExitWhenGone(claudePid);
      byte[] data = Encoding.UTF8.GetBytes(line + "\n");
      uint written;
      if (!WriteFile(h, data, (uint)data.Length, out written, IntPtr.Zero)) return;
      string answer = AwaitAnswer(h, id);
      if (cut && answer != "deny") answer = null; // the island never showed all of it: only deny counts
      string decision = Decision(answer, always.Length > 0 ? suggestion : null);
      if (decision != null) Print(decision);
    } finally {
      CloseHandle(h);
    }
  }

  const int MaxAct = 2000;      // longer: cut, and not allowed from the island
  const int MaxAlways = 160;    // a longer "always" label: the island doesn't offer it
  const int MaxAlwaysItems = 10;

  // What is asked, in the tool's own words: the command, the URL, the search;
  // for a file edit the file and the change ("- " old lines, "+ " new ones),
  // for a write the file and its content. Any other tool: its whole input as
  // JSON. What the island shows must be all that gets approved.
  static string What(string tool, string toolInput) {
    if (toolInput == null) return "";
    if (tool == "Edit") {
      var f = TopLevelStrings(toolInput, new HashSet<string> { "file_path", "old_string", "new_string" });
      return Get(f, "file_path") + "\n" + Prefixed(Get(f, "old_string"), "- ") + "\n" + Prefixed(Get(f, "new_string"), "+ ")
        + (TopLevelRaw(toolInput, "replace_all") == "true" ? "\n(every occurrence)" : "");
    }
    if (tool == "MultiEdit") {
      var sb = new StringBuilder(Get(TopLevelStrings(toolInput, new HashSet<string> { "file_path" }), "file_path"));
      var keys = new HashSet<string> { "old_string", "new_string" };
      var edits = Items(TopLevelRaw(toolInput, "edits"), 51);
      if (edits.Count > 50) return toolInput.Trim();
      foreach (string edit in edits) {
        var f = TopLevelStrings(edit, keys);
        sb.Append('\n').Append(Prefixed(Get(f, "old_string"), "- ")).Append('\n').Append(Prefixed(Get(f, "new_string"), "+ "));
        if (TopLevelRaw(edit, "replace_all") == "true") sb.Append("\n(every occurrence)");
      }
      return sb.ToString();
    }
    if (tool == "Write") {
      var f = TopLevelStrings(toolInput, new HashSet<string> { "file_path", "content" });
      return Get(f, "file_path") + "\n" + Get(f, "content");
    }
    string key = null;
    if (tool == "Bash" || tool == "PowerShell") key = "command";
    else if (tool == "WebFetch") key = "url";       // its prompt only steers the summary of the page
    else if (tool == "WebSearch") key = "query";
    if (key == null) return toolInput.Trim();
    return Get(TopLevelStrings(toolInput, new HashSet<string> { key }), key);
  }

  // Every line of s with a prefix ("- " removed, "+ " added).
  static string Prefixed(string s, string prefix) {
    return prefix + s.Replace("\r\n", "\n").Replace("\n", "\n" + prefix);
  }

  // The label of the "always" answer: exactly what Claude's first permission
  // suggestion applies (every rule or folder, and where it is kept), or empty
  // when that can't be said in a short line. Empty: the island doesn't offer it.
  static string AlwaysLabel(string suggestion) {
    if (suggestion == null) return "";
    var t = TopLevelStrings(suggestion, new HashSet<string> { "type", "mode", "behavior", "destination" });
    string where = Where(Get(t, "destination"));
    if (where == null) return "";
    string type = Get(t, "type");
    string what = null;
    if (type == "addRules" && Get(t, "behavior") == "allow") {
      var rules = Items(TopLevelRaw(suggestion, "rules"), MaxAlwaysItems + 1);
      if (rules.Count == 0 || rules.Count > MaxAlwaysItems) return "";
      var parts = new List<string>();
      var keys = new HashSet<string> { "toolName", "ruleContent" };
      foreach (string rule in rules) {
        var r = TopLevelStrings(rule, keys);
        string tool = Get(r, "toolName");
        if (tool.Length == 0) return "";
        string content = Get(r, "ruleContent");
        parts.Add(content.Length > 0 ? tool + "(" + content + ")" : tool);
      }
      what = string.Join(", ", parts);
    } else if (type == "addDirectories") {
      var items = Items(TopLevelRaw(suggestion, "directories"), MaxAlwaysItems + 1);
      if (items.Count == 0 || items.Count > MaxAlwaysItems) return "";
      var dirs = new List<string>();
      foreach (string item in items) {
        if (item[0] != '"') return "";
        int i = 0;
        string dir = ReadString(item, ref i);
        if (dir.Length == 0) return "";
        dirs.Add(dir);
      }
      what = "files in " + string.Join(", ", dirs);
    } else if (type == "setMode" && Get(t, "mode") == "acceptEdits") {
      what = "file edits"; // never other modes (bypassPermissions)
    }
    if (what == null) return "";
    string label = what + " " + where;
    return label.Length > MaxAlways || Hidden(label) ? "" : label;
  }

  // Where Claude keeps an "always" answer, in words; null for anything else.
  static string Where(string destination) {
    switch (destination) {
      case "session": return "for this session";
      case "localSettings": return "in this project";
      case "projectSettings": return "in this project (shared)";
      case "userSettings": return "in every project";
      default: return null;
    }
  }

  // Control characters, the ones that reorder text (bidi) and invisible ones
  // (zero-width, soft hyphen, BOM).
  static bool Hidden(string s) {
    foreach (char c in s) {
      if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c == '­' || c == '؜' || (c >= '​' && c <= '‏')
        || (c >= '‪' && c <= '‮') || (c >= '⁠' && c <= '⁩') || c == '﻿') return true;
    }
    return false;
  }

  // The hook's decision JSON for the island's answer, or null (no decision).
  // suggestion: the raw first permission suggestion, returned as is for "always".
  static string Decision(string answer, string suggestion) {
    const string head = "{\"hookSpecificOutput\":{\"hookEventName\":\"PermissionRequest\",\"decision\":{";
    // "always" without a rule the island showed is no answer (never a plain allow
    // under an "Always allowed" label): Claude asks in the terminal as before.
    if (answer == "always" && suggestion != null)
      return head + "\"behavior\":\"allow\",\"updatedPermissions\":[" + suggestion + "]}}}";
    if (answer == "allow") return head + "\"behavior\":\"allow\"}}}";
    if (answer == "deny") return head + "\"behavior\":\"deny\",\"message\":\"Denied from the island.\"}}}";
    return null;
  }

  // Reads reply lines until one is {"id":<id>,"answer":...}; null when the
  // island closes the connection first.
  static string AwaitAnswer(IntPtr h, string id) {
    var keys = new HashSet<string> { "id", "answer" };
    var line = new MemoryStream();
    byte[] buf = new byte[4096];
    while (true) {
      uint got;
      if (!ReadFile(h, buf, (uint)buf.Length, out got, IntPtr.Zero)) return null;
      for (int n = 0; n < got; n++) {
        if (buf[n] != (byte)'\n') {
          if (line.Length < 65536) line.WriteByte(buf[n]);
          continue;
        }
        var r = TopLevelStrings(Encoding.UTF8.GetString(line.ToArray()), keys);
        line.SetLength(0);
        if (Get(r, "id") == id) return Get(r, "answer");
      }
    }
  }

  // The pipe's server must run as this Windows user: while the island is not
  // running, another user could create the pipe name and answer for us.
  static bool OwnServer(IntPtr pipe) {
    uint pid;
    if (!GetNamedPipeServerProcessId(pipe, out pid)) return false;
    IntPtr p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (p == IntPtr.Zero) return false;
    try {
      IntPtr token;
      if (!OpenProcessToken(p, TOKEN_QUERY, out token)) return false;
      try {
        using (var server = new WindowsIdentity(token))
        using (var me = WindowsIdentity.GetCurrent()) return server.User != null && server.User == me.User;
      } finally {
        CloseHandle(token);
      }
    } catch (Exception) {
      return false;
    } finally {
      CloseHandle(p);
    }
  }

  // Claude Code stops the hook when the question is answered in its terminal.
  // Should Claude go away instead, stop too (the island then drops the
  // question), and never outlive the hook's 600 s timeout.
  static void ExitWhenGone(uint pid) {
    var t = new Thread(() => {
      IntPtr p = pid != 0 ? OpenProcess(SYNCHRONIZE, false, pid) : IntPtr.Zero;
      if (p != IntPtr.Zero) WaitForSingleObject(p, 610000);
      else Thread.Sleep(610000);
      Environment.Exit(0);
    });
    t.IsBackground = true;
    t.Start();
  }

  static string NewId() {
    var b = new byte[8];
    using (var rng = new System.Security.Cryptography.RNGCryptoServiceProvider()) rng.GetBytes(b);
    var sb = new StringBuilder(16);
    foreach (byte x in b) sb.Append(x.ToString("x2"));
    return sb.ToString();
  }

  // Newlines and tabs as spaces (a CRLF as one), trimmed.
  static string OneLine(string s) {
    var sb = new StringBuilder(s.Length);
    for (int n = 0; n < s.Length; n++) {
      char c = s[n];
      if (c == '\r' && n + 1 < s.Length && s[n + 1] == '\n') continue;
      sb.Append(c == '\r' || c == '\n' || c == '\t' ? ' ' : c);
    }
    return sb.ToString().Trim();
  }

  // ---- status ------------------------------------------------------------------

  static void Status(bool tee) {
    byte[] input;
    using (var ms = new MemoryStream()) {
      Console.OpenStandardInput().CopyTo(ms);
      input = ms.ToArray();
    }
    if (tee) {
      try {
        var o = Console.OpenStandardOutput();
        o.Write(input, 0, input.Length);
        o.Flush();
      } catch (Exception) {
      }
      // End of input for the status line command after us now, not after the send.
      CloseHandle(GetStdHandle(STD_OUTPUT_HANDLE));
    }

    string s = new UTF8Encoding(false).GetString(input);
    if (s.Length > 0 && s[0] == '﻿') s = s.Substring(1);
    int i = SkipWs(s, 0);
    if (i >= s.Length || s[i] != '{') return;
    var sb = new StringBuilder("{\"v\":1,\"src\":\"claude\",\"event\":\"Usage\"");
    Field(sb, "session", Get(TopLevelStrings(s, new HashSet<string> { "session_id" }), "session_id"), 100);
    string limits = TopLevelRaw(s, "rate_limits");
    Window(sb, "five", limits, "five_hour");
    Window(sb, "week", limits, "seven_day");
    sb.Append(",\"t\":").Append(NowMs());
    sb.Append('}');
    Send(PipeName(), sb.ToString(), 300);
  }

  // ,"<name>":{"p":<percent used>,"r":<reset, Unix s>} when both are numbers.
  static void Window(StringBuilder sb, string name, string limits, string key) {
    if (limits == null) return;
    string w = TopLevelRaw(limits, key);
    if (w == null) return;
    double p, r;
    if (!Number(TopLevelRaw(w, "used_percentage"), out p) || !Number(TopLevelRaw(w, "resets_at"), out r)) return;
    if (Math.Abs(r) > 1e12) return;
    sb.Append(",\"").Append(name).Append("\":{\"p\":").Append(p.ToString("R", CultureInfo.InvariantCulture));
    sb.Append(",\"r\":").Append(((long)Math.Round(r)).ToString(CultureInfo.InvariantCulture)).Append('}');
  }

  static bool Number(string raw, out double v) {
    v = 0;
    if (raw == null) return false;
    return double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out v) && !double.IsNaN(v) && !double.IsInfinity(v);
  }

  static string Get(Dictionary<string, string> d, string k) {
    string v;
    return d.TryGetValue(k, out v) ? v : "";
  }

  static void Field(StringBuilder sb, string name, string value, int max) {
    if (string.IsNullOrEmpty(value)) return;
    sb.Append(",\"").Append(name).Append("\":");
    JsonString(sb, value, max);
  }

  static void JsonString(StringBuilder sb, string value, int max) {
    // Never cut between the two halves of a surrogate pair.
    if (value.Length > max) value = value.Substring(0, char.IsHighSurrogate(value[max - 1]) ? max - 1 : max);
    sb.Append('"');
    foreach (char c in value) {
      if (c == '"') sb.Append("\\\"");
      else if (c == '\\') sb.Append("\\\\");
      else if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
      else sb.Append(c);
    }
    sb.Append('"');
  }

  // Ids of background_tasks entries that are subagents still running
  // (not shells, monitors or teammates: those never keep a session waiting).
  static List<string> RunningSubagents(string array) {
    var ids = new List<string>();
    var keys = new HashSet<string> { "id", "type", "status" };
    int i = SkipWs(array, 0);
    if (i >= array.Length || array[i] != '[') return ids;
    i++;
    while (true) {
      i = SkipWs(array, i);
      if (i >= array.Length || array[i] == ']') break;
      if (array[i] == ',') { i++; continue; }
      int end = SkipValue(array, i);
      if (array[i] == '{') {
        var t = TopLevelStrings(array.Substring(i, end - i), keys);
        if (Get(t, "type") == "subagent" && Get(t, "status") == "running" && Get(t, "id").Length > 0) ids.Add(Get(t, "id"));
      }
      if (end <= i) break;
      i = end;
    }
    return ids;
  }

  // Same name the island listens on: per Windows user. Tests point every
  // command at their own pipe with ISLAND_PIPE (a pipe path, nothing else).
  static string PipeName() {
    string test = Environment.GetEnvironmentVariable("ISLAND_PIPE");
    if (!string.IsNullOrEmpty(test) && test.StartsWith(@"\\.\pipe\", StringComparison.OrdinalIgnoreCase)) return test;
    var sb = new StringBuilder();
    foreach (char c in Environment.UserName.ToLowerInvariant()) sb.Append(char.IsLetterOrDigit(c) && c < 128 ? c : '_');
    return @"\\.\pipe\island-" + sb.ToString();
  }

  // Only to an island of this Windows user: while island isn't running,
  // another user could hold the pipe name and read what Claude is doing.
  static void Send(string pipe, string line, int timeoutMs) {
    IntPtr h = OpenPipe(pipe, GENERIC_WRITE, timeoutMs);
    if (h == INVALID_HANDLE) return;
    try {
      if (!OwnServer(h)) return;
      byte[] data = Encoding.UTF8.GetBytes(line + "\n");
      uint written;
      WriteFile(h, data, (uint)data.Length, out written, IntPtr.Zero);
    } finally {
      CloseHandle(h);
    }
  }

  // A client handle to the pipe, or INVALID_HANDLE. Identification only: the
  // pipe's server can learn who we are but never act as us (by default a
  // server holding SeImpersonatePrivilege could run code with our token).
  static IntPtr OpenPipe(string pipe, uint access, int timeoutMs) {
    var clock = System.Diagnostics.Stopwatch.StartNew();
    while (true) {
      IntPtr h = CreateFileW(pipe, access, 0, IntPtr.Zero, OPEN_EXISTING, SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, IntPtr.Zero);
      if (h != INVALID_HANDLE) return h;
      // Busy: every instance is taken for a moment, wait a little. Anything
      // else (no island running) is final.
      if (Marshal.GetLastWin32Error() != ERROR_PIPE_BUSY) return INVALID_HANDLE;
      int left = timeoutMs - (int)clock.ElapsedMilliseconds;
      if (left <= 0) return INVALID_HANDLE;
      if (!WaitNamedPipeW(pipe, (uint)left)) Thread.Sleep(Math.Min(left, 20));
    }
  }

  // Reads the string values of a few top-level keys and skips everything
  // else (tool_input / tool_response can be big and nested).
  static Dictionary<string, string> TopLevelStrings(string s, HashSet<string> want) {
    var d = new Dictionary<string, string>();
    int i = SkipWs(s, 0);
    if (i >= s.Length || s[i] != '{') return d;
    i++;
    while (true) {
      i = SkipWs(s, i);
      if (i >= s.Length || s[i] == '}') break;
      if (s[i] == ',') { i++; continue; }
      if (s[i] != '"') break;
      string key = ReadString(s, ref i);
      i = SkipWs(s, i);
      if (i >= s.Length || s[i] != ':') break;
      i = SkipWs(s, i + 1);
      if (i < s.Length && s[i] == '"' && want.Contains(key)) d[key] = ReadString(s, ref i);
      else i = SkipValue(s, i);
    }
    return d;
  }

  // The raw JSON of one top-level key's value, or null when it is absent.
  static string TopLevelRaw(string s, string want) {
    int i = SkipWs(s, 0);
    if (i >= s.Length || s[i] != '{') return null;
    i++;
    while (true) {
      i = SkipWs(s, i);
      if (i >= s.Length || s[i] == '}') return null;
      if (s[i] == ',') { i++; continue; }
      if (s[i] != '"') return null;
      string key = ReadString(s, ref i);
      i = SkipWs(s, i);
      if (i >= s.Length || s[i] != ':') return null;
      i = SkipWs(s, i + 1);
      int end = SkipValue(s, i);
      if (key == want) return s.Substring(i, end - i);
      if (end <= i) return null;
      i = end;
    }
  }

  // The raw JSON of an array's items (at most max), empty for anything else.
  static List<string> Items(string array, int max) {
    var items = new List<string>();
    if (array == null) return items;
    int i = SkipWs(array, 0);
    if (i >= array.Length || array[i] != '[') return items;
    i++;
    while (items.Count < max) {
      i = SkipWs(array, i);
      if (i >= array.Length || array[i] == ']') break;
      if (array[i] == ',') { i++; continue; }
      int end = SkipValue(array, i);
      if (end <= i) break;
      items.Add(array.Substring(i, end - i));
      i = end;
    }
    return items;
  }

  static string FirstItem(string array) {
    var items = Items(array, 1);
    return items.Count > 0 ? items[0] : null;
  }

  static int SkipWs(string s, int i) {
    while (i < s.Length && char.IsWhiteSpace(s[i])) i++;
    return i;
  }

  static string ReadString(string s, ref int i) {
    var sb = new StringBuilder();
    i++;
    while (i < s.Length) {
      char c = s[i++];
      if (c == '"') break;
      if (c != '\\' || i >= s.Length) { sb.Append(c); continue; }
      char e = s[i++];
      switch (e) {
        case 'n': sb.Append('\n'); break;
        case 't': sb.Append('\t'); break;
        case 'r': sb.Append('\r'); break;
        case 'b': sb.Append('\b'); break;
        case 'f': sb.Append('\f'); break;
        case 'u':
          if (i + 4 <= s.Length) { sb.Append((char)Convert.ToInt32(s.Substring(i, 4), 16)); i += 4; }
          break;
        default: sb.Append(e); break;
      }
    }
    return sb.ToString();
  }

  static int SkipString(string s, int i) {
    i++;
    while (i < s.Length) {
      char c = s[i++];
      if (c == '\\') i++;
      else if (c == '"') break;
    }
    return i;
  }

  static int SkipValue(string s, int i) {
    if (i >= s.Length) return i;
    char c = s[i];
    if (c == '"') return SkipString(s, i);
    if (c == '{' || c == '[') {
      int depth = 0;
      while (i < s.Length) {
        char ch = s[i];
        if (ch == '"') { i = SkipString(s, i); continue; }
        if (ch == '{' || ch == '[') depth++;
        else if (ch == '}' || ch == ']') { depth--; if (depth == 0) return i + 1; }
        i++;
      }
      return i;
    }
    while (i < s.Length && s[i] != ',' && s[i] != '}' && s[i] != ']' && !char.IsWhiteSpace(s[i])) i++;
    return i;
  }

  // ---- which Claude, which window ---------------------------------------------

  static readonly HashSet<string> Shells = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "bash.exe", "sh.exe", "cmd.exe", "powershell.exe", "pwsh.exe", "conhost.exe", "env.exe",
  };

  // The process that ran the hook: the first ancestor that is not a shell
  // (Claude Code spawns exec-form hooks directly, shell-form ones via a shell).
  static uint ClaudePid() {
    var parent = new Dictionary<uint, uint>();
    var name = new Dictionary<uint, string>();
    IntPtr snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE) return 0;
    try {
      var e = new PROCESSENTRY32();
      e.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
      if (Process32FirstW(snap, ref e)) {
        do {
          parent[e.th32ProcessID] = e.th32ParentProcessID;
          name[e.th32ProcessID] = e.szExeFile;
        } while (Process32NextW(snap, ref e));
      }
    } finally {
      CloseHandle(snap);
    }
    uint pid = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
    for (int n = 0; n < 16; n++) {
      uint p;
      if (!parent.TryGetValue(pid, out p) || p == 0 || !name.ContainsKey(p)) return 0;
      pid = p;
      if (!Shells.Contains(name[pid])) return pid;
    }
    return 0;
  }

  // The terminal window Claude runs in. Its console window is the real window
  // for a classic console; in Windows Terminal it is a hidden pseudo-console
  // window owned by the terminal's window, so take the root owner.
  static IntPtr TerminalWindow(uint pid) {
    FreeConsole();
    if (AttachConsole(pid)) {
      IntPtr con = GetConsoleWindow();
      FreeConsole();
      if (con != IntPtr.Zero) {
        IntPtr root = GetAncestor(con, GA_ROOTOWNER);
        if (root != IntPtr.Zero && IsWindowVisible(root)) return root;
        if (IsWindowVisible(con)) return con;
      }
    }
    return IntPtr.Zero;
  }

  // ---- state and focus ------------------------------------------------------------

  static string State() {
    int q = 0;
    SHQueryUserNotificationState(out q);
    IntPtr fg = GetForegroundWindow();
    IntPtr root = fg == IntPtr.Zero ? IntPtr.Zero : GetAncestor(fg, GA_ROOTOWNER);
    return "{\"quns\":" + q + ",\"dnd\":" + QuietHoursProfile() + ",\"fg\":" + fg.ToInt64() + ",\"fgRoot\":" + root.ToInt64() + "}";
  }

  // Do Not Disturb / Focus assist is not part of the notification state above.
  // The shell publishes its active quiet-hours profile as a WNF state
  // (undocumented): 0 off, 1 priority only (Windows 11 Do Not Disturb),
  // 2 alarms only. -1 when it can't be read.
  static int QuietHoursProfile() {
    try {
      ulong name = 0x0D83063EA3BF1C75UL; // WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED
      byte[] buf = new byte[16];
      uint size = (uint)buf.Length;
      uint stamp;
      int status = NtQueryWnfStateData(ref name, IntPtr.Zero, IntPtr.Zero, out stamp, buf, ref size);
      if (status != 0 || size < 4) return -1;
      return BitConverter.ToInt32(buf, 0);
    } catch (Exception) {
      return -1;
    }
  }

  // Windows only lets a process take the foreground in some cases; joining the
  // input of the current foreground thread is the usual way to be allowed.
  static bool Focus(IntPtr h) {
    if (!IsWindow(h)) return false;
    if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
    IntPtr fg = GetForegroundWindow();
    uint ignored;
    uint fgThread = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out ignored);
    uint me = GetCurrentThreadId();
    bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    if (attached) AttachThreadInput(me, fgThread, false);
    return GetForegroundWindow() == h;
  }

  // ---- activate -------------------------------------------------------------------

  // The id is what Windows' media info names the player: an AppUserModelID
  // ("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" for the Store Spotify) or,
  // for unpackaged apps, often just the exe ("Spotify.exe", "Chrome", "MSEdge").
  // ---- borderless capture --------------------------------------------------

  // Windows draws a colored border (pink on 26H2) around a screen while it is
  // captured, which the glass does whenever the island is open. Chromium asks
  // for no border, and Windows grants that to unpackaged apps, but a packaged
  // one (the Store build) also needs the graphicsCaptureWithoutBorder capability
  // and the user's consent, which only this request records. Windows answers from
  // Settings > Privacy & security > Screenshot borders; on Yatin's PC it said
  // Allowed in 1.9 s without a prompt. Run by island, so it has the package's
  // identity. Unpackaged, it is Allowed at once.
  static string Borderless() {
    try {
      return RequestBorderless();
    } catch (Exception) {
      return "unsupported"; // Windows 10: GraphicsCaptureAccess doesn't exist
    }
  }

  // Its own method: on a Windows without these types, compiling it is what
  // fails, and Borderless() catches that.
  [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
  static string RequestBorderless() {
    var op = Windows.Graphics.Capture.GraphicsCaptureAccess.RequestAccessAsync(
      Windows.Graphics.Capture.GraphicsCaptureAccessKind.Borderless);
    int start = Environment.TickCount;
    // No AsTask without the SDK (see smtc.cs): poll. A prompt waits for the user.
    while (op.Status == Windows.Foundation.AsyncStatus.Started) {
      if (Environment.TickCount - start > 60000) {
        op.Cancel();
        return "timeout";
      }
      Thread.Sleep(20);
    }
    if (op.Status != Windows.Foundation.AsyncStatus.Completed) return "failed";
    return op.GetResults().ToString();
  }

  static string Activate(string aumid) {
    IntPtr h = FindAppWindow(aumid);
    if (h != IntPtr.Zero) return Focus(h) ? "ok" : "failed";
    if (aumid.IndexOf('!') >= 0) return Launch(aumid);
    return "none";
  }

  // The front-most window the taskbar would show for that app, or zero.
  static IntPtr FindAppWindow(string aumid) {
    var windows = new List<IntPtr>();
    EnumWindows((h, lp) => { windows.Add(h); return true; }, IntPtr.Zero); // top of the z-order first
    var byPid = new Dictionary<uint, bool>();
    foreach (IntPtr h in windows) {
      if (!Candidate(h)) continue;
      if (Same(WindowAppId(h), aumid)) return h;
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      bool match;
      if (!byPid.TryGetValue(pid, out match)) {
        match = ProcessMatches(pid, aumid);
        byPid[pid] = match;
      }
      if (match) return h;
    }
    return IntPtr.Zero;
  }

  // Top-level, unowned, shown or minimized, not cloaked (another virtual
  // desktop, a suspended app's frame), not a tool window, has a title.
  static bool Candidate(IntPtr h) {
    if (GetWindow(h, GW_OWNER) != IntPtr.Zero) return false;
    if (!IsWindowVisible(h) && !IsIconic(h)) return false;
    int cloaked;
    if (DwmGetWindowAttribute(h, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) return false;
    if ((GetWindowLong(h, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0) return false;
    return GetWindowTextLength(h) > 0;
  }

  static bool Same(string a, string b) {
    return string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
  }

  // The window's own AppUserModelID (what the taskbar groups it by), or null.
  // Covers Store apps shown in ApplicationFrameHost's frame windows.
  static string WindowAppId(IntPtr h) {
    IPropertyStore store = null;
    try {
      Guid iid = IID_IPropertyStore;
      if (SHGetPropertyStoreForWindow(h, ref iid, out store) != 0 || store == null) return null;
      PROPERTYKEY key = new PROPERTYKEY();
      key.fmtid = FMTID_AppUserModel;
      key.pid = PID_AppUserModel_ID;
      PROPVARIANT v;
      if (store.GetValue(ref key, out v) != 0) return null;
      try {
        return v.vt == VT_LPWSTR && v.p != IntPtr.Zero ? Marshal.PtrToStringUni(v.p) : null;
      } finally {
        PropVariantClear(ref v);
      }
    } catch (Exception) {
      return null;
    } finally {
      if (store != null) Marshal.ReleaseComObject(store);
    }
  }

  // The process is the app: its packaged AppUserModelID, or its exe name with
  // or without ".exe".
  static bool ProcessMatches(uint pid, string aumid) {
    IntPtr p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (p == IntPtr.Zero) return false;
    try {
      uint len = 130; // APPLICATION_USER_MODEL_ID_MAX_LENGTH
      var id = new StringBuilder((int)len);
      if (GetApplicationUserModelId(p, ref len, id) == 0 && Same(id.ToString(), aumid)) return true;
      uint size = 1024;
      var image = new StringBuilder((int)size);
      if (!QueryFullProcessImageName(p, 0, image, ref size)) return false;
      string file = Path.GetFileName(image.ToString());
      return Same(file, aumid) || Same(Path.GetFileNameWithoutExtension(file), aumid);
    } catch (Exception) {
      return false;
    } finally {
      CloseHandle(p);
    }
  }

  // A packaged app with no window: start (or wake) it the way the Start menu does.
  static string Launch(string aumid) {
    object m = null;
    try {
      m = new ApplicationActivationManager();
      uint pid;
      ((IApplicationActivationManager)m).ActivateApplication(aumid, null, 0, out pid);
      return "launched";
    } catch (Exception) {
      return "none";
    } finally {
      if (m != null) Marshal.ReleaseComObject(m);
    }
  }

  // ---- Win32 ----------------------------------------------------------------------

  const uint GENERIC_READ = 0x80000000;
  const uint GENERIC_WRITE = 0x40000000;
  const uint OPEN_EXISTING = 3;
  const uint SECURITY_SQOS_PRESENT = 0x00100000;
  const uint SECURITY_IDENTIFICATION = 0x00010000;
  const uint SYNCHRONIZE = 0x00100000;
  const uint TOKEN_QUERY = 0x0008;
  const int STD_OUTPUT_HANDLE = -11;
  const int ERROR_PIPE_BUSY = 231;
  const uint TH32CS_SNAPPROCESS = 0x2;
  const uint GA_ROOTOWNER = 3;
  const int SW_RESTORE = 9;
  const uint GW_OWNER = 4;
  const int GWL_EXSTYLE = -20;
  const int WS_EX_TOOLWINDOW = 0x80;
  const int DWMWA_CLOAKED = 14;
  const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const ushort VT_LPWSTR = 31;
  const uint PID_AppUserModel_ID = 5;
  static readonly Guid FMTID_AppUserModel = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
  static readonly Guid IID_IPropertyStore = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
  static readonly IntPtr INVALID_HANDLE = new IntPtr(-1);

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32 {
    public uint dwSize;
    public uint cntUsage;
    public uint th32ProcessID;
    public IntPtr th32DefaultHeapID;
    public uint th32ModuleID;
    public uint cntThreads;
    public uint th32ParentProcessID;
    public int pcPriClassBase;
    public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct PROPERTYKEY {
    public Guid fmtid;
    public uint pid;
  }

  // Only the type and the first pointer of the union are read (VT_LPWSTR).
  // 16 bytes on 32-bit, 24 on 64-bit, like the real one.
  [StructLayout(LayoutKind.Sequential)]
  struct PROPVARIANT {
    public ushort vt;
    public ushort reserved1;
    public ushort reserved2;
    public ushort reserved3;
    public IntPtr p;
    public IntPtr p2;
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int GetAt(uint index, out PROPERTYKEY key);
    [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
    [PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT value);
    [PreserveSig] int Commit();
  }

  [ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IApplicationActivationManager {
    void ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint processId);
    void ActivateForFile([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, IntPtr itemArray, [MarshalAs(UnmanagedType.LPWStr)] string verb, out uint processId);
    void ActivateForProtocol([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, IntPtr itemArray, out uint processId);
  }

  [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")]
  class ApplicationActivationManager { }

  delegate bool EnumWindowsProc(IntPtr h, IntPtr lParam);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool WaitNamedPipeW(string name, uint timeout);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool WriteFile(IntPtr h, byte[] buffer, uint count, out uint written, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool ReadFile(IntPtr h, byte[] buffer, uint count, out uint read, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out uint pid);
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref PROCESSENTRY32 e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref PROCESSENTRY32 e);
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach, uint to, bool on);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll", EntryPoint = "GetWindowTextLengthW")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern int GetApplicationUserModelId(IntPtr process, ref uint length, StringBuilder id);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "QueryFullProcessImageNameW")]
  static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);
  [DllImport("shell32.dll")]
  static extern int SHGetPropertyStoreForWindow(IntPtr h, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT v);
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
  [DllImport("ntdll.dll")]
  static extern int NtQueryWnfStateData(ref ulong stateName, IntPtr typeId, IntPtr explicitScope, out uint changeStamp, byte[] buffer, ref uint bufferSize);
}
