const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listen = (channel) => (cb) => ipcRenderer.on(channel, (_e, value) => cb(value));

contextBridge.exposeInMainWorld('island', {
  snapshot: () => ipcRenderer.invoke('snapshot'),
  onState: listen('island-state'),
  onConfig: listen('config'),
  onCapture: listen('capture'),
  onMedia: listen('media-state'),
  onArt: listen('media-art'),
  onPrivacy: listen('privacy'), // { cam: [app names], mic: [app names], closed: show the closed notch }
  media: (cmd) => ipcRenderer.send('media-cmd', String(cmd)),
  // Song name / artist name clicked (main looks the artist up in its own state by index).
  openPlayer: () => ipcRenderer.send('open-player'),
  openArtist: (i) => ipcRenderer.send('open-artist', Number(i)),
  // Spotify only (media/spotify-extras.js): { song, rev, title, artist, album, next: [{ name, artist }], waiting,
  // liked: true | false | null, facts }
  onSpotify: listen('spotify'),
  spotifyRefresh: () => ipcRenderer.send('spotify-refresh'), // the mouse reached Next
  spotifyJump: (rev, n) => ipcRenderer.invoke('spotify-jump', { rev: Number(rev), n: Number(n) }), // resolves to whether it worked
  spotifyLike: (song, on) => ipcRenderer.send('spotify-like', { song: Number(song), on: !!on }),
  debug: (msg) => ipcRenderer.send('debug', String(msg)),
  // island.log (diag-log.js): open timings, page visibility, frame gaps, swipes on Ctrl+Alt+D
  diagOpen: (t) => ipcRenderer.send('diag', {
    kind: 'open', recvAt: Number(t.recvAt), vis: String(t.vis), wait: Number(t.wait), first: Number(t.first),
  }),
  diag: (text) => ipcRenderer.send('diag', { kind: 'text', text: String(text) }),
  onDiagDump: listen('diag-dump'),
  hold: (on) => ipcRenderer.send('hold', !!on),
  shapeSize: (h) => ipcRenderer.send('shape-size', Number(h)),
  onShelf: listen('shelf'),
  // Path on disk of a dropped File, or '' when it only exists in memory.
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  shelfAdd: (paths) => ipcRenderer.send('shelf-add', paths.map(String)),
  shelfAddData: (name, bytes) => ipcRenderer.send('shelf-add-data', { name: String(name), bytes }),
  shelfRemove: (id) => ipcRenderer.send('shelf-remove', String(id)),
  shelfClear: () => ipcRenderer.send('shelf-clear'),
  shelfOpen: (id) => ipcRenderer.send('shelf-open', String(id)),
  shelfDrag: (ids) => ipcRenderer.send('shelf-drag', ids.map(String)),
  // Calendar: dates are 'YYYY-MM-DD'. Changes resolve to the date's { note, tasks }, or null when refused.
  calendarState: (open, editing) => ipcRenderer.send('calendar-state', !!open, !!editing), // may the window have the keyboard
  calendarRange: (from, to) => ipcRenderer.invoke('calendar-range', String(from), String(to)), // { date: { note, tasks } }
  calendarNote: (date, text) => ipcRenderer.invoke('calendar-note', String(date), String(text)),
  calendarTaskAdd: (date, text) => ipcRenderer.invoke('calendar-task-add', String(date), String(text)),
  calendarTaskSet: (date, id, patch) => ipcRenderer.invoke('calendar-task-set', String(date), String(id), { ...patch }), // { text } or { completed }
  calendarTaskRemove: (date, id) => ipcRenderer.invoke('calendar-task-remove', String(date), String(id)),
  // Live activities (Claude Code)
  onOpenPage: listen('open-page'),
  onPeek: listen('peek'),
  onBanner: listen('banner'),
  onActivity: listen('activity'),
  peekClick: (id) => ipcRenderer.send('peek-click', String(id)),
  peekDismiss: (id) => ipcRenderer.send('peek-dismiss', String(id)),
  activityJump: (id) => ipcRenderer.send('activity-jump', String(id)),
  activityDismiss: (id) => ipcRenderer.send('activity-dismiss', String(id)),
  // allow | always | deny; resolves false when it didn't count (answered in the terminal meanwhile)
  activityAnswer: (id, answer) => ipcRenderer.invoke('activity-answer', String(id), String(answer)),
  activityReview: () => ipcRenderer.send('activity-review'), // open the island on the Claude Code page
});
