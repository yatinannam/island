// smtc.exe: bridge between Windows System Media Transport Controls and the island.
//
// Built at runtime by main.js with the C# compiler that ships with Windows
// (.NET Framework 4.x csc.exe), so no SDK is needed. C# 5 only: no $"", no ?.
//
// stdout: one JSON object per line
//   {"type":"state", ...}   current session, or {"type":"state","none":true}
//   {"type":"art", "key":..., "mime":..., "data":base64 | null}
//   {"type":"privacy", "cam":[app names], "mic":[app names]}
//                           apps using the camera / microphone right now (from
//                           the CapabilityAccessManager ConsentStore); sent at
//                           start and whenever the lists change
//   {"type":"error", "message":...}
// stdin: one command per line: toggle | next | prev | seek <ms>
// Exits when stdin closes, so it never outlives the app.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using Windows.Foundation;
using Windows.Media.Control;
using Windows.Storage.Streams;

static class Smtc {
  static readonly object Gate = new object();
  static readonly object OutGate = new object();
  static GlobalSystemMediaTransportControlsSessionManager manager;
  static GlobalSystemMediaTransportControlsSession current;
  static Timer debounce;
  static string lastState;
  static string lastArtKey;

  static int Main() {
    Console.OutputEncoding = new UTF8Encoding(false);
    try {
      manager = Await(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
    } catch (Exception e) {
      Error("RequestAsync failed: " + e.Message);
      return 1;
    }
    debounce = new Timer(delegate { Emit(); }, null, Timeout.Infinite, Timeout.Infinite);
    manager.CurrentSessionChanged += OnCurrentChanged;
    manager.SessionsChanged += OnSessionsChanged;
    PickSession();
    Emit();

    // Background thread: the process still exits when stdin closes.
    var privacy = new Thread(Privacy.Run);
    privacy.IsBackground = true;
    privacy.Start();

    string line;
    while ((line = Console.ReadLine()) != null) {
      try { Command(line.Trim()); } catch (Exception e) { Error(line + ": " + e.Message); }
    }
    return 0;
  }

  static T Await<T>(IAsyncOperation<T> op) {
    var sw = Stopwatch.StartNew();
    while (op.Status == AsyncStatus.Started) {
      if (sw.ElapsedMilliseconds > 5000) throw new TimeoutException("WinRT call timed out");
      Thread.Sleep(2);
    }
    if (op.Status != AsyncStatus.Completed) throw new InvalidOperationException("WinRT call " + op.Status);
    return op.GetResults();
  }

  // ---- session tracking -------------------------------------------------

  static void OnCurrentChanged(GlobalSystemMediaTransportControlsSessionManager m, CurrentSessionChangedEventArgs a) {
    PickSession();
    Schedule();
  }

  static void OnSessionsChanged(GlobalSystemMediaTransportControlsSessionManager m, SessionsChangedEventArgs a) {
    PickSession();
    Schedule();
  }

  static void OnMedia(GlobalSystemMediaTransportControlsSession s, MediaPropertiesChangedEventArgs a) { Schedule(); }
  static void OnPlayback(GlobalSystemMediaTransportControlsSession s, PlaybackInfoChangedEventArgs a) { Schedule(); }
  static void OnTimeline(GlobalSystemMediaTransportControlsSession s, TimelinePropertiesChangedEventArgs a) { Schedule(); }

  // Windows' current session, or any playing session when Windows has none.
  static void PickSession() {
    lock (Gate) {
      GlobalSystemMediaTransportControlsSession next = null;
      try {
        next = manager.GetCurrentSession();
        if (next == null) {
          foreach (var s in manager.GetSessions()) {
            if (s.GetPlaybackInfo().PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing) { next = s; break; }
          }
        }
      } catch (Exception e) {
        Error("PickSession: " + e.Message);
      }
      if (SameSession(next, current)) return;
      if (current != null) {
        try {
          current.MediaPropertiesChanged -= OnMedia;
          current.PlaybackInfoChanged -= OnPlayback;
          current.TimelinePropertiesChanged -= OnTimeline;
        } catch (Exception) { }
      }
      current = next;
      lastArtKey = null;
      if (current != null) {
        current.MediaPropertiesChanged += OnMedia;
        current.PlaybackInfoChanged += OnPlayback;
        current.TimelinePropertiesChanged += OnTimeline;
      }
    }
  }

  static bool SameSession(GlobalSystemMediaTransportControlsSession a, GlobalSystemMediaTransportControlsSession b) {
    if (a == null || b == null) return a == b;
    try { return a.SourceAppUserModelId == b.SourceAppUserModelId; } catch (Exception) { return false; }
  }

  // Apps fire several change events per track; coalesce them.
  static void Schedule() { debounce.Change(60, Timeout.Infinite); }

  // ---- output -----------------------------------------------------------

  static void Emit() {
    lock (Gate) {
      var s = current;
      if (s == null) {
        WriteState("{\"type\":\"state\",\"none\":true}");
        lastArtKey = null;
        return;
      }
      try {
        var props = Await(s.TryGetMediaPropertiesAsync());
        var playback = s.GetPlaybackInfo();
        var timeline = s.GetTimelineProperties();
        var controls = playback.Controls;

        long updated = 0;
        try { updated = timeline.LastUpdatedTime.ToUnixTimeMilliseconds(); } catch (Exception) { }
        var duration = timeline.EndTime - timeline.StartTime;
        var position = timeline.Position - timeline.StartTime;

        var sb = new StringBuilder(256);
        sb.Append("{\"type\":\"state\"");
        Field(sb, "app", s.SourceAppUserModelId);
        Field(sb, "title", props.Title);
        Field(sb, "artist", props.Artist);
        Field(sb, "album", props.AlbumTitle);
        Field(sb, "status", playback.PlaybackStatus.ToString().ToLowerInvariant());
        sb.Append(",\"position\":").Append((long)position.TotalMilliseconds);
        sb.Append(",\"duration\":").Append((long)duration.TotalMilliseconds);
        sb.Append(",\"updatedAt\":").Append(updated);
        Flag(sb, "canToggle", controls.IsPlayPauseToggleEnabled);
        Flag(sb, "canNext", controls.IsNextEnabled);
        Flag(sb, "canPrev", controls.IsPreviousEnabled);
        Flag(sb, "canSeek", controls.IsPlaybackPositionEnabled);
        sb.Append('}');
        WriteState(sb.ToString());

        string artKey = s.SourceAppUserModelId + "|" + props.Title + "|" + props.Artist + "|" + props.AlbumTitle;
        if (artKey != lastArtKey) EmitArt(props, artKey);
      } catch (Exception e) {
        Error("Emit: " + e.Message);
      }
    }
  }

  static void EmitArt(GlobalSystemMediaTransportControlsSessionMediaProperties props, string key) {
    string data = null, mime = null;
    try {
      if (props.Thumbnail != null) {
        var stream = Await(props.Thumbnail.OpenReadAsync());
        var size = (uint)stream.Size;
        if (size > 0 && size < 8 * 1024 * 1024) {
          var reader = new DataReader(stream);
          Await(reader.LoadAsync(size));
          var bytes = new byte[size];
          reader.ReadBytes(bytes);
          data = Convert.ToBase64String(bytes);
          mime = stream.ContentType;
        }
      }
    } catch (Exception e) {
      Error("art: " + e.Message);
    }
    // Some apps publish the title before the artwork; retry on the next event.
    if (data != null) lastArtKey = key;
    var sb = new StringBuilder(data == null ? 128 : data.Length + 128);
    sb.Append("{\"type\":\"art\"");
    Field(sb, "key", key);
    Field(sb, "mime", mime);
    Field(sb, "data", data);
    sb.Append('}');
    Write(sb.ToString());
  }

  static void WriteState(string json) {
    if (json == lastState) return;
    lastState = json;
    Write(json);
  }

  static void Error(string message) {
    var sb = new StringBuilder();
    sb.Append("{\"type\":\"error\"");
    Field(sb, "message", message);
    sb.Append('}');
    Write(sb.ToString());
  }

  static void Write(string line) {
    lock (OutGate) {
      Console.Out.Write(line);
      Console.Out.Write('\n');
      Console.Out.Flush();
    }
  }

  static void Flag(StringBuilder sb, string name, bool value) {
    sb.Append(",\"").Append(name).Append("\":").Append(value ? "true" : "false");
  }

  static void Field(StringBuilder sb, string name, string value) {
    sb.Append(",\"").Append(name).Append("\":");
    Quote(sb, value);
  }

  // ,"name":["a","b"]
  static void Strings(StringBuilder sb, string name, List<string> values) {
    sb.Append(",\"").Append(name).Append("\":[");
    for (int i = 0; i < values.Count; i++) {
      if (i > 0) sb.Append(',');
      Quote(sb, values[i]);
    }
    sb.Append(']');
  }

  static void Quote(StringBuilder sb, string value) {
    if (value == null) { sb.Append("null"); return; }
    sb.Append('"');
    foreach (char c in value) {
      switch (c) {
        case '"': sb.Append("\\\""); break;
        case '\\': sb.Append("\\\\"); break;
        case '\n': sb.Append("\\n"); break;
        case '\r': sb.Append("\\r"); break;
        case '\t': sb.Append("\\t"); break;
        default:
          if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
          else sb.Append(c);
          break;
      }
    }
    sb.Append('"');
  }

  // ---- commands ---------------------------------------------------------

  static void Command(string line) {
    if (line.Length == 0) return;
    GlobalSystemMediaTransportControlsSession s;
    lock (Gate) { s = current; }
    if (s == null) return;
    var parts = line.Split(' ');
    switch (parts[0]) {
      case "toggle": Await(s.TryTogglePlayPauseAsync()); break;
      case "next": Await(s.TrySkipNextAsync()); break;
      case "prev": Await(s.TrySkipPreviousAsync()); break;
      case "seek":
        long ms;
        if (parts.Length > 1 && long.TryParse(parts[1], out ms) && ms >= 0) {
          // The island counts from the start of the timeline (position - StartTime), like Emit.
          var start = s.GetTimelineProperties().StartTime;
          Await(s.TryChangePlaybackPositionAsync((start + TimeSpan.FromMilliseconds(ms)).Ticks));
        }
        break;
      default: Error("unknown command " + parts[0]); break;
    }
    Schedule();
  }

  // ---- camera / microphone in use ---------------------------------------
  //
  // Windows records camera and microphone use per app under
  // HKCU\...\CapabilityAccessManager\ConsentStore\webcam and ...\microphone:
  // one subkey per packaged app (MSTeams_8wekyb3d8bbwe), and under NonPackaged
  // one per exe path with # for \ (C:#Program Files#...#chrome.exe). Each has
  // the QWORDs LastUsedTimeStart and LastUsedTimeStop (FILETIME); an app uses
  // the device right now while Stop is 0 and Start is set.
  // The thread watches both keys with RegNotifyChangeKeyValue (async
  // notifications belong to the thread that registered them, so it stays
  // alive), rescans after each change and every 60 s, and writes a privacy
  // line only when the lists change. ISLAND_PRIVACY_ROOT (a path under HKCU)
  // replaces the ConsentStore path, so tests never touch the real one.

  static class Privacy {
    const string ConsentStore = "Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore";
    static readonly string[] Capabilities = { "webcam", "microphone" };
    const int KEY_NOTIFY = 0x0010;
    const int KEY_READ = 0x20019;
    const int REG_NOTIFY_CHANGE_NAME = 0x1;
    const int REG_NOTIFY_CHANGE_LAST_SET = 0x4;
    const int ERROR_SUCCESS = 0;
    const int ERROR_FILE_NOT_FOUND = 2;
    static readonly IntPtr HKEY_CURRENT_USER = new IntPtr(unchecked((int)0x80000001));

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    static extern int RegOpenKeyEx(IntPtr hKey, string subKey, int options, int samDesired, out IntPtr result);

    [DllImport("advapi32.dll")]
    static extern int RegNotifyChangeKeyValue(IntPtr hKey, bool watchSubtree, int notifyFilter, Microsoft.Win32.SafeHandles.SafeWaitHandle hEvent, bool asynchronous);

    [DllImport("advapi32.dll")]
    static extern int RegCloseKey(IntPtr hKey);

    static readonly HashSet<string> reported = new HashSet<string>();
    static string last;

    public static void Run() {
      try {
        string root = Root();
        int n = Capabilities.Length;
        var events = new ManualResetEvent[n];
        var keys = new IntPtr[n];
        var armed = new bool[n];
        for (int i = 0; i < n; i++) events[i] = new ManualResetEvent(false);
        while (true) {
          // A notification fires once; re-arm only the keys that fired (or never
          // armed), so a quiet key does not pile up registrations every 60 s.
          for (int i = 0; i < n; i++) {
            if (armed[i] && !events[i].WaitOne(0)) continue;
            events[i].Reset();
            try {
              armed[i] = Arm(ref keys[i], root + "\\" + Capabilities[i], events[i]);
            } catch (Exception e) {
              armed[i] = false;
              Report("privacy watch: " + e.Message);
            }
          }
          try { Scan(root); } catch (Exception e) { Report("privacy scan: " + e.Message); }
          WaitHandle.WaitAny(events, 60000);
          Thread.Sleep(150); // an app writes several values per start or stop: one rescan
        }
      } catch (Exception e) {
        Report("privacy: " + e.Message);
      }
    }

    static string Root() {
      string root = Environment.GetEnvironmentVariable("ISLAND_PRIVACY_ROOT");
      if (root == null) return ConsentStore;
      root = root.Trim().Trim('\\');
      if (root.StartsWith("HKCU\\", StringComparison.OrdinalIgnoreCase)) root = root.Substring(5);
      else if (root.StartsWith("HKEY_CURRENT_USER\\", StringComparison.OrdinalIgnoreCase)) root = root.Substring(18);
      return root.Length > 0 ? root : ConsentStore;
    }

    // Opens the key when needed and arms a one-shot change notification on it
    // (whole subtree: new subkeys and changed values). False when the key is
    // missing or cannot be watched; the 60 s rescan tries again.
    static bool Arm(ref IntPtr key, string path, ManualResetEvent ev) {
      for (int attempt = 0; attempt < 2; attempt++) {
        if (key == IntPtr.Zero) {
          IntPtr h;
          int rc = RegOpenKeyEx(HKEY_CURRENT_USER, path, 0, KEY_NOTIFY | KEY_READ, out h);
          if (rc != ERROR_SUCCESS) {
            if (rc != ERROR_FILE_NOT_FOUND) Report("RegOpenKeyEx " + path + ": error " + rc);
            return false;
          }
          key = h;
        }
        int r = RegNotifyChangeKeyValue(key, true, REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET, ev.SafeWaitHandle, true);
        if (r == ERROR_SUCCESS) return true;
        // A deleted key (ERROR_KEY_DELETED) keeps a stale handle: reopen once.
        RegCloseKey(key);
        key = IntPtr.Zero;
        if (attempt == 1) Report("RegNotifyChangeKeyValue " + path + ": error " + r);
      }
      return false;
    }

    static void Scan(string root) {
      var sb = new StringBuilder(128);
      sb.Append("{\"type\":\"privacy\"");
      Strings(sb, "cam", InUse(root + "\\webcam"));
      Strings(sb, "mic", InUse(root + "\\microphone"));
      sb.Append('}');
      string json = sb.ToString();
      if (json == last) return;
      last = json;
      Write(json);
    }

    // Display names of the apps using this capability now, deduped and sorted.
    static List<string> InUse(string path) {
      var names = new List<string>();
      using (var key = Registry.CurrentUser.OpenSubKey(path)) {
        if (key == null) return names;
        foreach (var sub in key.GetSubKeyNames()) {
          if (sub.Equals("NonPackaged", StringComparison.OrdinalIgnoreCase)) {
            using (var np = key.OpenSubKey(sub)) {
              if (np == null) continue;
              foreach (var exe in np.GetSubKeyNames()) {
                if (Active(np, exe) && Running(exe)) Add(names, ExeName(exe));
              }
            }
          } else if (Active(key, sub)) {
            Add(names, PackageName(sub));
          }
        }
      }
      names.Sort(StringComparer.OrdinalIgnoreCase);
      return names;
    }

    static void Add(List<string> names, string name) {
      if (!names.Contains(name)) names.Add(name);
    }

    // In use: LastUsedTimeStop present and 0, LastUsedTimeStart > 0.
    static bool Active(RegistryKey parent, string name) {
      try {
        using (var k = parent.OpenSubKey(name)) {
          if (k == null) return false;
          return Qword(k.GetValue("LastUsedTimeStart")) > 0 && Qword(k.GetValue("LastUsedTimeStop")) == 0;
        }
      } catch (Exception) {
        return false;
      }
    }

    // An app that crashed while using the device can leave LastUsedTimeStop at 0
    // for good: an unpackaged entry counts only while a process with that exe name
    // runs (checked on each scan; the 60 s rescan clears a crashed one).
    static bool Running(string sub) {
      try {
        string name = Path.GetFileNameWithoutExtension(sub.Replace('#', '\\'));
        var procs = Process.GetProcessesByName(name);
        bool any = procs.Length > 0;
        foreach (var p in procs) p.Dispose();
        return any;
      } catch (Exception) {
        return true; // can't tell: show the dot rather than hide real use
      }
    }

    // -1 when missing or not a number.
    static long Qword(object v) {
      if (v is long) return (long)v;
      if (v is int) return (int)v;
      return -1;
    }

    // C:#Program Files#Google#Chrome#Application#chrome.exe -> "Google Chrome"
    // (the exe's FileDescription), else the file name without extension.
    static string ExeName(string sub) {
      string path = sub.Replace('#', '\\');
      try {
        string desc = FileVersionInfo.GetVersionInfo(path).FileDescription;
        if (desc != null && desc.Trim().Length > 0) return desc.Trim();
      } catch (Exception) { }
      try {
        string name = Path.GetFileNameWithoutExtension(path);
        if (!string.IsNullOrEmpty(name)) return name;
      } catch (Exception) { }
      return path;
    }

    // Microsoft.WindowsCamera_8wekyb3d8bbwe -> "Windows Camera",
    // MSTeams_8wekyb3d8bbwe -> "MS Teams".
    static string PackageName(string sub) {
      string name = sub;
      int us = name.IndexOf('_');
      if (us > 0) name = name.Substring(0, us);
      int dot = name.LastIndexOf('.');
      if (dot >= 0 && dot < name.Length - 1) name = name.Substring(dot + 1);
      var sb = new StringBuilder(name.Length + 4);
      for (int i = 0; i < name.Length; i++) {
        char c = name[i];
        if (i > 0 && char.IsUpper(c)) {
          char prev = name[i - 1];
          bool nextLower = i + 1 < name.Length && char.IsLower(name[i + 1]);
          if (char.IsLower(prev) || (char.IsUpper(prev) && nextLower)) sb.Append(' ');
        }
        sb.Append(c);
      }
      string words = sb.ToString().Trim();
      return words.Length > 0 ? words : sub;
    }

    // Each distinct message once, so a broken key cannot flood the log.
    static void Report(string message) {
      lock (reported) {
        if (reported.Count >= 50 || !reported.Add(message)) return;
      }
      Error(message);
    }
  }
}
