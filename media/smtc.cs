// smtc.exe: bridge between Windows System Media Transport Controls and the island.
//
// Built at runtime by main.js with the C# compiler that ships with Windows
// (.NET Framework 4.x csc.exe), so no SDK is needed. C# 5 only: no $"", no ?.
//
// stdout: one JSON object per line
//   {"type":"state", ...}   current session, or {"type":"state","none":true}
//   {"type":"art", "key":..., "mime":..., "data":base64 | null}
//   {"type":"privacy", "cam":[app names], "mic":[app names]}
//                           apps using the camera (Media Foundation sensor
//                           activity) / microphone (capture audio sessions) right
//                           now; sent at start and whenever the lists change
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
  // Camera: Media Foundation's sensor activity monitor calls back whenever a
  // process starts or stops streaming from a camera (no polling). Microphone:
  // the audio sessions on the capture endpoints; Active = recording now. They
  // are read every 2 s (about 3 ms), or right after a camera change.
  // Windows' registry record of this (CapabilityAccessManager\ConsentStore,
  // LastUsedTimeStart/Stop) stopped being updated with the November 2026
  // updates (entries say PersistedInDatabase=1), so it is not used.
  // ISLAND_PRIVACY_FAKE=<file> replaces both with a file of "cam <pid>" and
  // "mic <pid>" lines, read every 300 ms (tests).

  internal static void OnCameraReport(IMFSensorActivitiesReport report) { Privacy.OnCamera(report); }

  static class Privacy {
    const int MF_VERSION = 0x00020070;
    const int PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const int eCapture = 1;
    const int DEVICE_STATE_ACTIVE = 1;
    const int AudioSessionStateActive = 1;
    const int CLSCTX_ALL = 23;

    [DllImport("mfplat.dll")] static extern int MFStartup(int version, int flags);
    [DllImport("mfsensorgroup.dll")] static extern int MFCreateSensorActivityMonitor(IMFSensorActivitiesReportCallback callback, out IMFSensorActivityMonitor monitor);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "QueryFullProcessImageNameW")]
    static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    static readonly HashSet<string> reported = new HashSet<string>();
    static readonly AutoResetEvent changed = new AutoResetEvent(false);
    static volatile uint[] camPids = new uint[0];
    // Kept for the life of the process: the callback lives as long as the monitor.
    static IMFSensorActivityMonitor monitor;
    static CameraCallback callback;
    static IMMDeviceEnumerator devices;
    static string last;

    public static void Run() {
      try {
        string fake = Environment.GetEnvironmentVariable("ISLAND_PRIVACY_FAKE");
        bool real = string.IsNullOrEmpty(fake);
        if (real) StartCamera();
        while (true) {
          uint[] cam, mic;
          if (real) { cam = camPids; mic = MicPids(); } else ReadFake(fake, out cam, out mic);
          Send(cam, mic);
          changed.WaitOne(real ? 2000 : 300);
        }
      } catch (Exception e) {
        Report("privacy: " + e.Message);
      }
    }

    static void StartCamera() {
      try {
        int hr = MFStartup(MF_VERSION, 0);
        if (hr != 0) { Report("MFStartup: 0x" + hr.ToString("x8")); return; }
        callback = new CameraCallback();
        hr = MFCreateSensorActivityMonitor(callback, out monitor);
        if (hr != 0) { Report("MFCreateSensorActivityMonitor: 0x" + hr.ToString("x8")); return; }
        hr = monitor.Start();
        if (hr != 0) Report("sensor activity monitor Start: 0x" + hr.ToString("x8"));
      } catch (Exception e) {
        Report("camera watch: " + e.Message); // e.g. a Windows without the sensor monitor: mic only
      }
    }

    // Called by Media Foundation on its own thread with every device's processes.
    internal static void OnCamera(IMFSensorActivitiesReport report) {
      var pids = new List<uint>();
      uint n;
      if (report.GetCount(out n) != 0) return;
      for (uint i = 0; i < n; i++) {
        IMFSensorActivityReport device;
        if (report.GetActivityReport(i, out device) != 0 || device == null) continue;
        try {
          uint count;
          if (device.GetProcessCount(out count) != 0) continue;
          for (uint j = 0; j < count; j++) {
            IMFSensorProcessActivity activity;
            if (device.GetProcessActivity(j, out activity) != 0 || activity == null) continue;
            try {
              uint pid;
              int streaming;
              // Windows itself (explorer) appears too, but not streaming.
              if (activity.GetStreamingState(out streaming) == 0 && streaming != 0 && activity.GetProcessId(out pid) == 0 && !pids.Contains(pid)) pids.Add(pid);
            } finally {
              Marshal.ReleaseComObject(activity);
            }
          }
        } finally {
          Marshal.ReleaseComObject(device);
        }
      }
      camPids = pids.ToArray();
      changed.Set();
    }

    static uint[] MicPids() {
      var pids = new List<uint>();
      try {
        if (devices == null) devices = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        IMMDeviceCollection list;
        if (devices.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE, out list) != 0) return pids.ToArray();
        try {
          uint n;
          list.GetCount(out n);
          for (uint i = 0; i < n; i++) {
            IMMDevice device;
            if (list.Item(i, out device) != 0 || device == null) continue;
            object o = null;
            IAudioSessionEnumerator sessions = null;
            try {
              Guid iid = typeof(IAudioSessionManager2).GUID;
              if (device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out o) != 0 || o == null) continue;
              if (((IAudioSessionManager2)o).GetSessionEnumerator(out sessions) != 0 || sessions == null) continue;
              int count;
              sessions.GetCount(out count);
              for (int k = 0; k < count; k++) {
                IAudioSessionControl2 session;
                if (sessions.GetSession(k, out session) != 0 || session == null) continue;
                try {
                  int state;
                  uint pid;
                  if (session.GetState(out state) == 0 && state == AudioSessionStateActive && session.GetProcessId(out pid) == 0 && pid != 0 && !pids.Contains(pid)) pids.Add(pid);
                } finally {
                  Marshal.ReleaseComObject(session);
                }
              }
            } finally {
              if (sessions != null) Marshal.ReleaseComObject(sessions);
              if (o != null) Marshal.ReleaseComObject(o);
              Marshal.ReleaseComObject(device);
            }
          }
        } finally {
          Marshal.ReleaseComObject(list);
        }
      } catch (Exception e) {
        Report("mic watch: " + e.Message);
      }
      return pids.ToArray();
    }

    static void ReadFake(string file, out uint[] cam, out uint[] mic) {
      var c = new List<uint>();
      var m = new List<uint>();
      try {
        foreach (var line in File.ReadAllLines(file)) {
          var parts = line.Trim().Split(' ');
          uint pid;
          if (parts.Length != 2 || !uint.TryParse(parts[1], out pid)) continue;
          if (parts[0] == "cam") c.Add(pid); else if (parts[0] == "mic") m.Add(pid);
        }
      } catch (Exception) { }
      cam = c.ToArray();
      mic = m.ToArray();
    }

    static void Send(uint[] cam, uint[] mic) {
      var sb = new StringBuilder(128);
      sb.Append("{\"type\":\"privacy\"");
      Strings(sb, "cam", Names(cam));
      Strings(sb, "mic", Names(mic));
      sb.Append('}');
      string json = sb.ToString();
      if (json == last) return;
      last = json;
      Write(json);
    }

    // App names for process ids, deduped and sorted; ids of processes that are gone drop out.
    static List<string> Names(uint[] pids) {
      var names = new List<string>();
      foreach (uint pid in pids) {
        string name = Name(pid);
        if (name != null && !names.Contains(name)) names.Add(name);
      }
      names.Sort(StringComparer.OrdinalIgnoreCase);
      return names;
    }

    // The exe's description ("Google Chrome"), else its file name split into
    // words ("WindowsCamera" -> "Windows Camera": Store apps' exes can't be read).
    static string Name(uint pid) {
      IntPtr p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
      if (p == IntPtr.Zero) return null;
      string path = null;
      try {
        var sb = new StringBuilder(1024);
        int size = sb.Capacity;
        if (QueryFullProcessImageName(p, 0, sb, ref size)) path = sb.ToString(0, size);
      } finally {
        CloseHandle(p);
      }
      if (path == null) return null;
      try {
        string desc = FileVersionInfo.GetVersionInfo(path).FileDescription;
        if (desc != null && desc.Trim().Length > 0) return desc.Trim();
      } catch (Exception) { }
      return Words(Path.GetFileNameWithoutExtension(path));
    }

    static string Words(string name) {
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
      return sb.ToString().Trim();
    }

    // Each distinct message once, so a broken device cannot flood the log.
    static void Report(string message) {
      lock (reported) {
        if (reported.Count >= 50 || !reported.Add(message)) return;
      }
      Error(message);
    }
  }
}

[ComVisible(true)]
class CameraCallback : IMFSensorActivitiesReportCallback {
  public int OnActivitiesReport(IMFSensorActivitiesReport report) {
    try { Smtc.OnCameraReport(report); } catch (Exception) { }
    return 0;
  }
}

// Media Foundation sensor activity (mfidl.h, Windows SDK 10.0.26100)
[ComImport, Guid("DE5072EE-DBE3-46DC-8A87-B6F631194751"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSensorActivitiesReportCallback {
  [PreserveSig] int OnActivitiesReport(IMFSensorActivitiesReport report);
}

[ComImport, Guid("683F7A5E-4A19-43CD-B1A9-DBF4AB3F7777"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSensorActivitiesReport {
  [PreserveSig] int GetCount(out uint count);
  [PreserveSig] int GetActivityReport(uint index, out IMFSensorActivityReport report);
  [PreserveSig] int GetActivityReportByDeviceName([MarshalAs(UnmanagedType.LPWStr)] string name, out IMFSensorActivityReport report);
}

[ComImport, Guid("3E8C4BE1-A8C2-4528-90DE-2851BDE5FEAD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSensorActivityReport {
  [PreserveSig] int GetFriendlyName([MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, uint cch, out uint written);
  [PreserveSig] int GetSymbolicLink([MarshalAs(UnmanagedType.LPWStr)] StringBuilder link, uint cch, out uint written);
  [PreserveSig] int GetProcessCount(out uint count);
  [PreserveSig] int GetProcessActivity(uint index, out IMFSensorProcessActivity activity);
}

[ComImport, Guid("39DC7F4A-B141-4719-813C-A7F46162A2B8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSensorProcessActivity {
  [PreserveSig] int GetProcessId(out uint pid);
  [PreserveSig] int GetStreamingState(out int streaming);
  [PreserveSig] int GetStreamingMode(out int mode);
  [PreserveSig] int GetReportTime(out long filetime);
}

[ComImport, Guid("D0CEF145-B3F4-4340-A2E5-7A5080CA05CB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMFSensorActivityMonitor {
  [PreserveSig] int Start();
  [PreserveSig] int Stop();
}

// Core Audio (mmdeviceapi.h, audiopolicy.h): the methods up to the ones used
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class MMDeviceEnumerator { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection {
  [PreserveSig] int GetCount(out uint count);
  [PreserveSig] int Item(uint index, out IMMDevice device);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
}

[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 {
  [PreserveSig] int GetAudioSessionControl(IntPtr sessionGuid, int flags, out IntPtr control);
  [PreserveSig] int GetSimpleAudioVolume(IntPtr sessionGuid, int flags, out IntPtr volume);
  [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
}

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator {
  [PreserveSig] int GetCount(out int count);
  [PreserveSig] int GetSession(int index, out IAudioSessionControl2 session);
}

[ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 {
  [PreserveSig] int GetState(out int state);
  [PreserveSig] int GetDisplayName(out IntPtr name);
  [PreserveSig] int SetDisplayName(IntPtr name, IntPtr context);
  [PreserveSig] int GetIconPath(out IntPtr path);
  [PreserveSig] int SetIconPath(IntPtr path, IntPtr context);
  [PreserveSig] int GetGroupingParam(out Guid param);
  [PreserveSig] int SetGroupingParam(ref Guid param, IntPtr context);
  [PreserveSig] int RegisterAudioSessionNotification(IntPtr client);
  [PreserveSig] int UnregisterAudioSessionNotification(IntPtr client);
  [PreserveSig] int GetSessionIdentifier(out IntPtr id);
  [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
  [PreserveSig] int GetProcessId(out uint pid);
}
