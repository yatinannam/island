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
//   islandctl state         Prints {"quns":N,"fg":H,"fgRoot":H}: the shell's
//                           notification state (fullscreen app, presentation, quiet
//                           time) and the foreground window.
//   islandctl focus <hwnd>  Brings that window to the front. Prints ok | failed.
//   islandctl activate <id> Brings the front-most window of the app with that
//                           AppUserModelID (the media app id Windows reports) to
//                           the front, restored. Prints ok | failed, or launched
//                           when a packaged app had no window and was started,
//                           or none.

using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class IslandCtl {
  static int Main(string[] args) {
    string cmd = args.Length > 0 ? args[0] : "";
    try {
      if (cmd == "hook") Hook(false);
      else if (cmd == "probe") Hook(true);
      else if (cmd == "state") Print(State());
      else if (cmd == "focus" && args.Length > 1) Print(Focus(new IntPtr(long.Parse(args[1]))) ? "ok" : "failed");
      else if (cmd == "activate" && args.Length > 1) Print(Activate(args[1]));
    } catch (Exception) {
      // Never fail the caller.
    }
    return 0;
  }

  static void Print(string s) {
    using (var o = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) o.Write(s);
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
    string input;
    using (var r = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false))) input = r.ReadToEnd();
    var f = TopLevelStrings(input, Wanted);
    string evt = Get(f, "hook_event_name");
    string session = Get(f, "session_id");
    if (evt.Length == 0 || session.Length == 0) return;

    uint claudePid = ClaudePid();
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
    sb.Append(",\"pid\":").Append(claudePid);
    sb.Append(",\"hwnd\":").Append(hwnd.ToInt64());
    sb.Append(",\"t\":").Append((long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds);
    sb.Append("}");

    if (probe) Print(sb.ToString() + "\n");
    else Send(PipeName(), sb.ToString());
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
    if (value.Length > max) value = value.Substring(0, max);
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

  // Same name the island listens on: per Windows user.
  static string PipeName() {
    var sb = new StringBuilder();
    foreach (char c in Environment.UserName.ToLowerInvariant()) sb.Append(char.IsLetterOrDigit(c) && c < 128 ? c : '_');
    return @"\\.\pipe\island-" + sb.ToString();
  }

  static void Send(string pipe, string line) {
    byte[] data = Encoding.UTF8.GetBytes(line + "\n");
    for (int attempt = 0; attempt < 3; attempt++) {
      IntPtr h = CreateFileW(pipe, GENERIC_WRITE, 0, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
      if (h != INVALID_HANDLE) {
        uint written;
        WriteFile(h, data, (uint)data.Length, out written, IntPtr.Zero);
        CloseHandle(h);
        return;
      }
      // Busy: every instance is taken for a moment, wait a little. Anything
      // else (no island running) is final.
      if (Marshal.GetLastWin32Error() != ERROR_PIPE_BUSY) return;
      WaitNamedPipeW(pipe, 300);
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

  const uint GENERIC_WRITE = 0x40000000;
  const uint OPEN_EXISTING = 3;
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
