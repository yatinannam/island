// Live activities in the island: the peek pill, the Activity page and the
// banner shown while the island is open. Main (activity/hub.js) decides what
// shows and when; this only draws it, plays the chimes and reports clicks.
// Loaded after island.html's own script, whose globals it uses ($, body,
// page, pager, renderDots, activityBadge, kick, stopCapture, stopTimer).
// With Claude Code off in settings (island's hooks not in Claude Code's
// settings) the page and its dot are gone and only droplet's Wi-Fi and Bluetooth
// peeks show here.
(() => {
  const ICONS = {
    ok: '<svg class="ic ic-ok" viewBox="0 0 16 16"><circle class="f" cx="8" cy="8" r="7"/><path d="M4.9 8.3 7 10.4l4.1-4.6"/></svg>',
    warn: '<svg class="ic ic-warn" viewBox="0 0 16 16"><circle class="f" cx="8" cy="8" r="7"/><path d="M8 4.4v4.4M8 11.3v.2"/></svg>',
    err: '<svg class="ic ic-err" viewBox="0 0 16 16"><circle class="f" cx="8" cy="8" r="7"/><path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"/></svg>',
    spin: '<svg class="ic ic-spin" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.6"/><path d="M8 2.4a5.6 5.6 0 0 1 5.6 5.6"/></svg>',
    dim: '<svg class="ic ic-dim" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>',
    wifi: '<svg class="ic ic-link" viewBox="0 0 16 16"><path d="M1.5 6.4a9.4 9.4 0 0 1 13 0M4 9.1a5.8 5.8 0 0 1 8 0"/><circle cx="8" cy="12.2" r="1.5"/></svg>',
    bt: '<svg class="ic ic-link" viewBox="0 0 16 16"><path d="M4.4 4.9 11.6 11 8 14.2V1.8L11.6 5 4.4 11.1"/></svg>',
  };
  const GO = '<svg class="go" viewBox="0 0 12 12"><path d="M4.5 2.5h5v5M9.5 2.5 3 9"/></svg>';
  const X = '<svg viewBox="0 0 10 10"><path d="M2 2l6 6M8 2 2 8"/></svg>';
  const IDLE_MS = 2 * 60 * 1000; // working, but no news for this long: probably stopped with Esc

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  // A permission question in words: "asks to run" and the chip's prefix ("$ git push").
  const VERBS = {
    Bash: ['asks to run', '$'], PowerShell: ['asks to run', '>'],
    Edit: ['asks to edit', 'Edit'], MultiEdit: ['asks to edit', 'Edit'], NotebookEdit: ['asks to edit', 'Edit'],
    Write: ['asks to write', 'Write'], WebFetch: ['asks to open', 'Fetch'], WebSearch: ['asks to search', 'Search'],
  };
  // An MCP tool's name without its server ("mcp__github__create_pull_request" ->
  // "create_pull_request"), for the pill, rows and banner, where the whole name pushed
  // the project out of the pill. The ask chip keeps the full name.
  const toolName = (t) => { const m = /^mcp__.+?__(.+)$/.exec(t || ''); return m ? m[1] : t; };
  const verbs = (tool) => VERBS[tool] || [`asks to use ${toolName(tool) || 'a tool'}`, tool || ''];
  const asker = (q) => q.label + (q.agentId ? ` › ${q.agent || 'agent'}` : '');

  // What is asked, with nothing hidden: control, bidi (reordering) and
  // invisible characters (zero-width, soft hyphen, BOM) show as �. In one line
  // (the peek) a line break shows as ⏎, so two commands never read as one; on
  // the page the lines break.
  const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f­؜​-‏‪-‮⁠-⁩﻿]/g;
  const plain = (s) => String(s).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(HIDDEN, '�');
  function fillCmd(node, q, oneLine) {
    node.replaceChildren(el('span', 'verb', verbs(q.tool)[1]));
    const text = plain(q.act || q.tool);
    if (oneLine) {
      text.split('\n').forEach((line, i) => {
        if (i) node.append(el('span', 'nl', '⏎'));
        node.append(document.createTextNode(line));
      });
    } else node.append(document.createTextNode(text));
    node.title = (q.desc ? plain(q.desc) + '\n\n' : '') + text;
  }

  // full: Deny / Always allow / Allow. review: the peek can't show all of it,
  // so Deny / Review (the page shows it whole). cut: too long for the island
  // to show at all: only Deny, the rest is answered in the terminal.
  function askButtons(q, mode, onAnswer, onReview) {
    const row = el('div', 'ask-btns');
    if (mode === 'cut') row.append(el('span', 'note', 'Too long to show here · answer in its terminal'));
    const add = (cls, label, fn, title, guarded) => {
      const b = el('button', cls, label);
      if (title) b.title = title;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (guarded && performance.now() < armedAt) return;
        fn();
      });
      row.append(b);
    };
    add('', 'Deny', () => onAnswer('deny'));
    if (mode === 'review') add('allow', 'Review', onReview, 'Show all of it in the island');
    if (mode !== 'full') return row;
    if (q.always) add('always', 'Always allow', () => onAnswer('always'), `Always allow ${q.always}`, true); // only when Claude offered it
    add('allow', 'Allow', () => onAnswer('allow'), '', true);
    return row;
  }

  // Allow and Always allow ignore clicks for a moment after a question shows
  // up where the cursor may already be: the peek dropping in under a click
  // meant for the window below it, the next question unfolding where the last
  // Allow was (a double click would answer both), the island opening on the
  // page from the pill or Review. Like a browser's permission prompt. Deny
  // always works.
  const ARM_MS = 500;
  let armedAt = 0;
  const rearm = () => { armedAt = performance.now() + ARM_MS; };
  let peekAskId = null; // the question the peek shows
  let pageAskId = null; // the question unfolded on the page
  let wasOpen = body.classList.contains('open');
  new MutationObserver(() => {
    const open = body.classList.contains('open');
    if (open && !wasOpen) rearm();
    wasOpen = open;
  }).observe(body, { attributes: true, attributeFilter: ['class'] });

  function dur(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${s % 60}s`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  }

  function ago(ts) {
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return 'now';
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
  }

  const agentsText = (n) => `${n} agent${n === 1 ? '' : 's'}`;

  // Peek / banner text: [icon] label  status  detail
  function peekParts(p) {
    const agents = p.agents ? ` · ${agentsText(p.agents)}` : '';
    switch (p.kind) {
      case 'finished': return { icon: ICONS.ok, status: 'finished', detail: dur(p.durationMs) + agents };
      case 'failed': return { icon: ICONS.err, status: 'ended on an error', detail: dur(p.durationMs) + agents };
      case 'question': return { icon: ICONS.warn, status: 'has a question', detail: '' };
      case 'connected': case 'disconnected': return {
        icon: p.icon === 'bt' ? ICONS.bt : ICONS.wifi, status: p.kind === 'connected' ? 'Connected' : 'Disconnected', detail: '',
      };
      default: return { icon: ICONS.warn, status: p.tool ? `needs you · ${toolName(p.tool)}` : 'needs you', detail: '', long: !!p.tool };
    }
  }

  // From droplet: Wi-Fi or a Bluetooth device. Its name is anyone's text, so what
  // is hidden in it is marked, as in a question.
  const isConnection = (p) => p.kind === 'connected' || p.kind === 'disconnected';
  const peekLabel = (p) => (isConnection(p) ? plain(p.label) : p.label);

  // ---- chimes ------------------------------------------------------------------
  // Two short soft tones made here: rising for finished, a double tap for
  // needs-you, falling for an error. Plays at the system volume.

  let lastChime = 0;
  function chime(kind) {
    const now = performance.now();
    if (now - lastChime < 900) return; // two at once: one chime
    lastChime = now;
    const notes = kind === 'finished' ? [[659.25, 0], [987.77, 0.12]]
      : kind === 'failed' ? [[587.33, 0], [392, 0.14]]
      : [[880, 0], [880, 0.17]];
    try {
      const ctx = new AudioContext();
      const master = ctx.createGain();
      master.gain.value = 0.14;
      master.connect(ctx.destination);
      const t0 = ctx.currentTime + 0.03;
      for (const [f, at] of notes) {
        // A sine and a quieter octave above, decaying like a small bell
        for (const [mult, amp, decay] of [[1, 1, 0.6], [2, 0.16, 0.28]]) {
          const o = ctx.createOscillator();
          o.frequency.value = f * mult;
          const g = ctx.createGain();
          const t = t0 + at;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(amp, t + 0.012);
          g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
          o.connect(g).connect(master);
          o.start(t);
          o.stop(t + decay + 0.05);
        }
      }
      setTimeout(() => ctx.close(), 1500);
    } catch {}
  }

  // ---- peek pill -----------------------------------------------------------------

  let peekData = null;
  let shownIcon = '';
  const setIcon = (icon) => { $('pillIcon').innerHTML = icon; shownIcon = icon; };
  // A permission peek walks through the waiting questions, oldest first:
  // answered so far in this peek (for "2 of 3"), and the answer's result,
  // shown in the pill for a second (kept when nothing else waits).
  let answeredInPeek = 0;
  let result = null; // { until, keep }
  let resultTimer = 0;

  function renderPeek() {
    const p = peekData;
    if (!p) {
      body.classList.remove('peek', 'ask');
      peekAskId = null; // the same question peeking again later drops in again
      answeredInPeek = 0;
      result = null;
      return;
    }
    // News about the same device while its peek shows: what changes fades over in
    // place, and the dot changes color (its CSS transition). Any other peek, a
    // question and its answer too, has nothing of a connection's left.
    const pill = $('pill');
    const inPlace = isConnection(p) && pill.classList.contains('conn') && body.classList.contains('peek');
    pill.classList.toggle('in-place', inPlace);
    pill.classList.toggle('conn', isConnection(p));
    pill.classList.toggle('off', p.kind === 'disconnected');
    const showingResult = result && (result.keep || Date.now() < result.until);
    const q = p.kind === 'permission' && !showingResult ? (activity.questions || [])[0] : null;
    if (q && q.id !== peekAskId) rearm();
    peekAskId = q ? q.id : null;
    if (q) {
      fillAsk(q);
      body.classList.add('ask');
    } else {
      body.classList.remove('ask');
      if (!showingResult) {
        const parts = peekParts(p);
        if (!inPlace || shownIcon !== parts.icon) setIcon(parts.icon);
        for (const [id, text] of [['pillLabel', peekLabel(p)], ['pillStatus', parts.status]]) {
          if (inPlace && $(id).textContent !== text) $(id).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
          $(id).textContent = text;
        }
        $('pillDetail').textContent = parts.detail;
        fitPill(parts.long);
      }
    }
    body.classList.add('peek');
  }

  // The status comes whole before the detail: flex shrinks both a little, and
  // "finished" read "finish…", "Always allowed" read "Always allow…". So when
  // the status would be cut, it stops shrinking and the detail gives way (or
  // goes, when only a sliver would be left), and then the name (a long device
  // name made it "Disconne…"). long: the status has a tool's name in it, of any
  // length, so without a detail it is the one to be cut. Sub-pixel: a fraction of
  // a pixel short is enough for the "…", and scrollWidth rounds.
  function fitPill(long = false) {
    const st = $('pillStatus'), dt = $('pillDetail');
    st.style.flexShrink = '';
    dt.hidden = false;
    if (!dt.textContent && long) return;
    const text = document.createRange();
    text.selectNodeContents(st);
    if (text.getBoundingClientRect().width <= st.getBoundingClientRect().width + 0.01) return;
    st.style.flexShrink = '0';
    if (dt.textContent && dt.getBoundingClientRect().width < 40) dt.hidden = true;
  }

  function fillAsk(q) {
    const top = $('askTop');
    top.innerHTML = ICONS.warn;
    top.append(el('b', '', q.label));
    if (q.agentId) top.append(el('span', 'agent', `› ${q.agent || 'agent'}`));
    top.append(el('span', 'what', verbs(q.tool)[0]));
    const total = answeredInPeek + activity.questions.length;
    if (total > 1) top.append(el('span', 'count', `${answeredInPeek + 1} of ${total}`));
    const term = el('button', 'term', 'Terminal ↗');
    term.title = 'Answer in its terminal';
    term.addEventListener('click', () => window.island.peekClick(q.session));
    top.append(term);
    const cmd = $('askCmd');
    fillCmd(cmd, q, true);
    // Allow only what the peek shows whole (the box is laid out even while hidden).
    // The text's own fractional width (scrollWidth rounds) must leave a few px spare.
    const range = document.createRange();
    range.selectNodeContents(cmd);
    const cs = getComputedStyle(cmd);
    const room = cmd.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const fits = range.getBoundingClientRect().width <= room - 4 && cmd.scrollWidth <= cmd.clientWidth;
    const mode = !q.cut && fits ? 'full' : 'review';
    $('askbox').querySelector('.ask-btns').replaceWith(askButtons(q, mode, (a) => answerFromPeek(q, a), () => {
      openQ = q.id;
      renderActivity();
      window.island.activityReview();
    }));
  }

  function answerFromPeek(q, a) {
    window.island.activityAnswer(q.id, a).then((ok) => {
      if (ok || !result) return;
      // Answered in the terminal a moment before: say so, not "Allowed"
      setIcon(ICONS.dim);
      $('pillStatus').textContent = 'Already answered';
      $('pillDetail').textContent = '';
      fitPill();
    });
    answeredInPeek++;
    activity.questions = activity.questions.filter((x) => x.id !== q.id); // main confirms a moment later
    setIcon(a === 'deny' ? ICONS.err : ICONS.ok);
    $('pillLabel').textContent = asker(q);
    $('pillStatus').textContent = a === 'deny' ? 'Denied' : a === 'always' ? 'Always allowed' : 'Allowed';
    $('pillDetail').textContent = a === 'always' ? q.always : '';
    fitPill();
    // The next question after a second; with none left the result stays until Claude moves on,
    // unless an older prompt still waits in the terminal (still).
    result = { until: Date.now() + 1000, keep: false };
    clearTimeout(resultTimer);
    resultTimer = setTimeout(() => {
      if (result && !activity.questions.length && !(peekData && peekData.still)) result.keep = true;
      else result = null;
      renderPeek();
      kick();
    }, 1000);
    renderPeek();
    kick();
  }

  // Claude usually moves on (and main ends the peek) a moment after an answer:
  // the answer's result still gets its second.
  let lingerTimer = 0;
  window.island.onPeek((p) => {
    clearTimeout(lingerTimer);
    const left = result && !result.keep ? result.until - Date.now() : 0;
    if (!p && peekData && left > 0) {
      lingerTimer = setTimeout(() => applyPeek(null), left);
      return;
    }
    applyPeek(p);
  });

  function applyPeek(p) {
    const was = peekData;
    peekData = p;
    if (!p || !was || was.key !== p.key) { answeredInPeek = 0; result = null; }
    renderPeek();
    if (p && p.chime) chime(p.kind);
    if (!p && !body.classList.contains('open')) {
      // Same as closing: keep the glass capture briefly, then stop it.
      clearTimeout(stopTimer);
      stopTimer = setTimeout(stopCapture, 4000);
    }
    kick();
  }

  $('pill').addEventListener('click', (e) => {
    if (!peekData) return;
    if (e.target.closest('#pillX')) window.island.peekDismiss(peekData.session);
    else window.island.peekClick(peekData.session);
  });

  // ---- banner (island open) -----------------------------------------------------------

  const CONNECTION_MS = 2500; // as its peek (activity/hub.js)
  const BANNER_MS = 4000;     // activity/hub.js holds a connection's banner until then
  let bannerTimer = 0;
  let connectionBanner = false; // the banner is about Wi-Fi or Bluetooth
  window.island.onBanner((p) => {
    const parts = peekParts(p);
    const banner = $('banner');
    banner.innerHTML = parts.icon;
    banner.append(el('b', '', peekLabel(p)));
    if (isConnection(p)) banner.append($('pill').querySelector('.link-dot').cloneNode(true));
    banner.append(el('span', '', parts.status + (parts.detail ? ' ' + parts.detail : '')));
    if (isConnection(p) && connectionBanner && banner.classList.contains('on')) { // changes in place, as the peek
      for (const c of banner.children) c.animate([{ opacity: 0 }, {}], { duration: 200, easing: 'ease-out' });
    }
    banner.classList.toggle('off', p.kind === 'disconnected');
    banner.classList.add('on');
    connectionBanner = isConnection(p);
    if (p.chime) chime(p.kind);
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => banner.classList.remove('on'), connectionBanner ? CONNECTION_MS : BANNER_MS);
  });

  // ---- Activity page ------------------------------------------------------------------

  let activity = { connected: 'off', sessions: [], questions: [], usage: null, usagePos: 'bottom' };
  let openQ = null; // the question unfolded on the page (default: the oldest)
  let scrolledQ = null; // the unfolded question the list keeps in view
  let userScrolled = false; // the wheel moved the list since: leave it be
  window.island.onOpenPage(() => { scrolledQ = null; }); // each open shows it again
  $('actList').addEventListener('wheel', () => { userScrolled = true; }, { passive: true, capture: true });

  // The session row. L: its agent lines (activity-rows.js).
  function rowParts(s, L) {
    switch (s.state) {
      case 'working':
        if (Date.now() - s.lastEventAt > IDLE_MS) return { icon: ICONS.dim, what: 'idle', when: ago(s.lastEventAt) };
        return {
          icon: ICONS.spin,
          what: 'working' + (L.running ? ` · ${agentsText(L.running)}` : ''),
          when: dur(Date.now() - s.turnStart),
        };
      case 'waiting': // the main agent replied; its subagents still work
        if (!L.running && (L.idle || Date.now() - s.lastEventAt > IDLE_MS)) {
          return { icon: ICONS.dim, what: 'idle', when: ago(s.lastEventAt) };
        }
        return {
          icon: ICONS.spin,
          what: L.running ? `waiting on ${agentsText(L.running)}` : 'wrapping up',
          when: dur(Date.now() - s.turnStart),
        };
      case 'needs':
        return {
          icon: ICONS.warn,
          what: s.needsKind === 'question' ? 'has a question'
            : s.tool ? `needs you · ${toolName(s.tool)}` : 'needs you',
          when: '',
        };
      case 'finished': {
        const agents = s.agentsUsed ? ` · ${agentsText(s.agentsUsed)}` : '';
        return { icon: ICONS.ok, what: `finished in ${dur(s.durationMs)}${agents}`, when: ago(s.endedAt) };
      }
      case 'failed': return { icon: ICONS.err, what: 'ended on an error', when: ago(s.endedAt) };
      case 'stopped': return { icon: ICONS.dim, what: 'closed', when: ago(s.endedAt) };
      default: return { icon: ICONS.dim, what: 'ready', when: '' };
    }
  }

  // A subagent line: [tree] icon  label  what  how long
  function agentParts(a) {
    const now = Date.now();
    switch (a.show) {
      case 'needs': return { icon: ICONS.warn, what: a.askTool ? `needs you · ${toolName(a.askTool)}` : 'needs you', when: '' };
      case 'done': return { icon: ICONS.ok, what: 'done', when: dur(a.endedAt - a.startedAt) };
      case 'idle': return { icon: ICONS.dim, what: 'idle', when: ago(a.lastEventAt) };
      default: return { icon: ICONS.spin, what: toolName(a.tool) || 'working', when: dur(now - a.startedAt) };
    }
  }

  // Rows are kept and updated in place (rebuilding them every second would
  // drop the hover under the cursor); only a changed shape rebuilds a row.
  // Keys: session id; `a:<session>:<agent>` for agent lines; `m:<session>` for "+N more".
  const rows = new Map(); // key -> { row, shape, icon }

  // A row with a waiting question unfolds it on click (the go arrow still
  // jumps to the terminal); others go to the session's terminal.
  function unfold(q) {
    openQ = q.id;
    renderActivity();
  }

  // Agent lines and the more line: no buttons; a click goes to the session's terminal.
  function buildSubRow(s, more, q) {
    const row = document.createElement('div');
    row.className = 'act-row sub' + (more ? ' more' : '') + (s.canJump ? ' jump' : '') + (q ? ' asking' : '');
    row.title = q ? 'Show what it asks' : s.canJump ? 'Go to its terminal' : '';
    row.innerHTML = '<span class="tree"></span><span class="i"></span><span class="name"></span><span class="what"></span><span class="when"></span>';
    row.addEventListener('click', () => {
      if (q) unfold(q);
      else if (s.canJump) window.island.activityJump(s.id);
    });
    return row;
  }

  function buildRow(s, q) {
    const row = document.createElement('div');
    row.className = 'act-row' + (s.canJump ? ' jump' : '') + (q ? ' asking' : '');
    row.title = q ? 'Show what it asks' : s.canJump ? 'Go to its terminal' : '';
    row.innerHTML = '<span class="i"></span><span class="name"></span><span class="what"></span><span class="when"></span>'
      + (s.canJump ? `<button class="go" title="Go to its terminal">${GO}</button>` : '')
      + `<button class="x" title="Remove from the list">${X}</button>`;
    row.addEventListener('click', (e) => {
      if (e.target.closest('.x')) window.island.activityDismiss(s.id);
      else if (e.target.closest('.go')) window.island.activityJump(s.id);
      else if (q) unfold(q);
      else if (s.canJump) window.island.activityJump(s.id);
    });
    return row;
  }

  // The unfolded question under its row: what Claude wants to do and the answers.
  function buildAsk(q) {
    // cut: only Deny is offered, so its start is enough (all 2000 chars pushed Deny ~45 lines down)
    const box = el('div', 'act-ask' + (q.agentId ? ' sub' : '') + (q.cut ? ' cut' : ''));
    const cmd = el('div', 'ask-cmd');
    fillCmd(cmd, q, false);
    box.append(cmd, askButtons(q, q.cut ? 'cut' : 'full', (a) => {
      window.island.activityAnswer(q.id, a);
      activity.questions = activity.questions.filter((x) => x.id !== q.id); // main confirms a moment later
      openQ = null;
      renderActivity();
    }));
    return box;
  }

  // ---- plan usage (5-hour and weekly limits) ------------------------------------------------

  function resetText(r) {
    const d = new Date(r * 1000);
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d - Date.now() < 20 * 3600 * 1000 ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  }

  function meter(label, w) {
    const m = el('span', 'meter' + (w.p >= 80 ? ' high' : ''));
    const bar = el('span', 'ubar');
    const fill = el('i');
    fill.style.setProperty('--p', Math.min(100, w.p) + '%');
    bar.append(fill);
    m.append(el('span', 'k', label), bar, el('span', 'v', Math.round(w.p) + '%'));
    return m;
  }

  let usageKey = '';
  function renderUsage() {
    // Only with sessions on the page: over the empty page's "No sessions yet" box
    // the line and its tips looked broken (Yatin's call: no sessions, no usage).
    const u = activity.connected !== 'off' && activity.sessions.length ? activity.usage : null;
    const pos = activity.usagePos === 'header' ? 'header' : 'bottom';
    const foot = $('actUsage'), head = $('actUsageHead');
    const key = JSON.stringify([u, pos, new Date().getMinutes()]);
    if (key === usageKey) return;
    usageKey = key;
    foot.replaceChildren();
    head.replaceChildren();
    foot.hidden = !(u && pos === 'bottom');
    head.hidden = !(u && pos === 'header');
    $('act').classList.toggle('usage-foot', !foot.hidden);
    if (!u) return;
    const target = pos === 'bottom' ? foot : head;
    const short = pos === 'header';
    // Both limits reached: "reached · back at" twice cut both times to "…"
    const both = !!(u.five && u.week && u.five.p >= 100 && u.week.p >= 100);
    for (const [w, name, shortName, limitName] of [[u.five, '5-hour', '5h', '5-hour limit'], [u.week, 'Week', 'Wk', 'Weekly limit']]) {
      if (!w) continue;
      // Each limit has its own tip over itself (one tip at the right end used to
      // list both, wherever the cursor was). The wrapper holds it: .ulimit clips.
      const item = el('span', 'uitem' + (w.p >= 100 ? ' lim' : ''));
      if (w.p >= 100) {
        const lim = el('span', 'ulimit', short ? `Limit · ${resetText(w.r)}` : both ? `${limitName} ` : `${limitName} reached `);
        if (!short) lim.append(el('span', '', `· ${both ? '' : 'back at '}${resetText(w.r)}`));
        item.append(lim);
      } else item.append(meter(short ? shortName : name, w));
      const tip = el('span', 'utip');
      tip.append(el('span', '', `${name}  `), document.createTextNode(`${Math.round(Math.min(w.p, 100))}% used · resets ${resetText(w.r)}`));
      item.append(tip);
      target.append(item);
    }
  }

  // Fill a row in place: icon, then texts (only what changed).
  function fill(r, parts, name) {
    if (r.icon !== parts.icon) { r.row.querySelector('.i').innerHTML = parts.icon; r.icon = parts.icon; }
    const set = (sel, text) => { const el = r.row.querySelector(sel); if (el.textContent !== text) el.textContent = text; };
    set('.name', name);
    set('.what', parts.what);
    set('.when', parts.when);
  }

  function rowFor(key, shape, build) {
    let r = rows.get(key);
    if (!r || r.shape !== shape) {
      const row = build();
      if (r) r.row.replaceWith(row);
      r = { row, shape, icon: '' };
      rows.set(key, r);
    }
    return r;
  }

  function renderActivity() {
    const list = $('actList');
    const sessions = activity.sessions;
    const now = Date.now();
    const order = [];
    const keys = new Set();
    let working = 0, needs = 0, agents = 0;
    // Waiting permission questions by session|agent; one is unfolded (the oldest unless picked).
    const questions = activity.questions || [];
    const asks = new Map();
    for (const q of questions) if (!asks.has(`${q.session}|${q.agentId}`)) asks.set(`${q.session}|${q.agentId}`, q);
    if (!questions.some((q) => q.id === openQ)) openQ = questions.length ? questions[0].id : null;
    if (openQ && openQ !== pageAskId) rearm();
    pageAskId = openQ;
    const withAsk = (q, row, key) => {
      row.classList.toggle('unfolded', !!q && q.id === openQ);
      if (!q || q.id !== openQ) return;
      const ak = `q:${q.id}`;
      const qr = rowFor(ak, key, () => buildAsk(q));
      order.push(qr.row);
      keys.add(ak);
    };
    for (const s of sessions) {
      // An agent with a waiting question counts as needing you before Claude's
      // notification says so (~6 s), so it sorts first and is never in "+N more".
      const L = agentLines((s.agents || []).map((a) => {
        const q = asks.get(`${s.id}|${a.id}`);
        return q && a.state === 'running' ? { ...a, state: 'needs', askTool: q.tool } : a;
      }), now);
      // A waiting question means it needs you, even before Claude's own
      // notification (~6 s later in a terminal; never with claude -p).
      const firstQ = questions.find((q) => q.session === s.id);
      const busy = !firstQ && (s.state === 'working' || s.state === 'waiting');
      if (busy && now - s.lastEventAt <= IDLE_MS && !(s.state === 'waiting' && !L.running && L.idle)) working++;
      if (s.state === 'needs' || firstQ) needs++;
      agents += L.running;
      // The main agent's question, else one from an agent with no line of its own
      // here (unknown to the hub, or past the line limit): it unfolds under the session.
      const lined = new Set(L.shown.map((a) => a.id));
      const unlined = questions.filter((q) => q.session === s.id && q.agentId && !lined.has(q.agentId));
      const sq = unlined.find((q) => q.id === openQ) || asks.get(`${s.id}|`) || unlined[0];
      const r = rowFor(s.id, `${s.canJump}|${s.state}|${sq ? sq.id : ''}`, () => buildRow(s, sq));
      fill(r, firstQ ? { icon: ICONS.warn, what: `needs you · ${toolName(firstQ.tool)}`, when: '' } : rowParts(s, L), s.label);
      order.push(r.row);
      keys.add(s.id);
      withAsk(sq, r.row, 'ask');
      L.shown.forEach((a, i) => {
        const key = `a:${s.id}:${a.id}`;
        const aq = asks.get(`${s.id}|${a.id}`);
        const ar = rowFor(key, `${s.canJump}|${aq ? aq.id : ''}`, () => buildSubRow(s, false, aq));
        ar.row.classList.toggle('last', i === L.shown.length - 1 && !L.hidden);
        fill(ar, aq ? { icon: ICONS.warn, what: `needs you · ${toolName(aq.tool)}`, when: '' } : agentParts(a), a.label);
        order.push(ar.row);
        keys.add(key);
        withAsk(aq, ar.row, 'ask');
      });
      if (L.hidden) {
        const key = `m:${s.id}`;
        const mr = rowFor(key, `${s.canJump}`, () => buildSubRow(s, true));
        mr.row.classList.add('last');
        fill(mr, { icon: '', what: `+${L.hidden} more${L.folded ? ` · ${L.folded} done` : ''}`, when: '' }, '');
        order.push(mr.row);
        keys.add(key);
      }
    }
    for (const [key, r] of rows) {
      if (!keys.has(key)) { r.row.remove(); rows.delete(key); }
    }
    if (order.length !== list.children.length || order.some((row, i) => list.children[i] !== row)) list.replaceChildren(...order);
    // Keep the unfolded question (with its row) in view as rows come and go above
    // it, until the wheel is used over the list. Only the list scrolls:
    // scrollIntoView could move the page track.
    const ask = openQ && rows.get(`q:${openQ}`);
    // The unfolded question and its row show whole with Allow / Deny: the usage
    // line steps aside, and the header too when that isn't enough. Before the
    // list is measured below: it grows.
    const act = $('act');
    act.classList.toggle('ask-open', !!ask);
    act.classList.remove('ask-tall');
    if (ask && list.clientHeight) {
      const above = ask.row.previousElementSibling || ask.row;
      if (ask.row.offsetTop + ask.row.offsetHeight - above.offsetTop > list.clientHeight) act.classList.add('ask-tall');
    }
    if (ask && body.classList.contains('open') && page === 2 && list.clientHeight) {
      if (openQ !== scrolledQ) { scrolledQ = openQ; userScrolled = false; }
    }
    if (ask && scrolledQ === openQ && !userScrolled && list.clientHeight) {
      const top = (ask.row.previousElementSibling || ask.row).offsetTop;
      const bottom = ask.row.offsetTop + ask.row.offsetHeight;
      let t = list.scrollTop;
      if (bottom - top > list.clientHeight) {
        t = ask.row.offsetTop; // no room for its row too: the question from its first line
      } else {
        if (bottom > t + list.clientHeight) t = bottom - list.clientHeight;
        if (top < t) t = top;
      }
      list.scrollTop = t;
    }
    $('actSummary').textContent = [
      needs && `${needs} need${needs === 1 ? 's' : ''} you`,
      working && `${working} working`,
      agents && agentsText(agents),
    ].filter(Boolean).join(' · ');
    $('act').classList.toggle('act-none', !sessions.length);
    $('actEmpty').innerHTML = activity.connected === 'partial'
      ? 'Not fully connected<small>Turn Claude Code off and on in island settings</small>'
      : 'No sessions yet<small>Claude Code sessions show up here</small>';
    const on = activity.connected !== 'off';
    body.classList.toggle('no-claude', !on);
    pager.setCount(on ? 3 : 2);
    activityBadge = on ? { n: working + needs, warn: needs > 0 } : { n: 0, warn: false };
    renderDots();
    renderUsage();
  }

  window.island.onActivity((a) => {
    activity = a && Array.isArray(a.sessions) ? a : { connected: 'off', sessions: [] };
    if (!Array.isArray(activity.questions)) activity.questions = [];
    // It must not lie over a question that has just unfolded on the page.
    if (connectionBanner && activity.questions.length) $('banner').classList.remove('on');
    renderActivity();
    if (peekData) { renderPeek(); kick(); } // a question answered in the terminal, or a new one
  });

  // Elapsed times tick while the Activity page is in view.
  setInterval(() => {
    if (body.classList.contains('open') && page === 2) renderActivity();
  }, 1000);

  window.island.snapshot().then((snap) => {
    if (snap.activity) activity = snap.activity;
    if (!Array.isArray(activity.questions)) activity.questions = [];
    renderActivity();
  });
})();
