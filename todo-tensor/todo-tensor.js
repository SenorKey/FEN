/* ToDo Tensor — ranks 0 to 4.

   Every idea is a node with a value from −1 to +1 for each parameter the
   list's owner has named (left pole … right pole), or no value yet. There is
   one scene and one camera; the rank only says how many of those values are
   drawn as axes:

     rank 0  no axes    every node in one point, which opens into a cluster
     rank 1  x          a line; nodes with no value wait in a tray below
     rank 2  x, y       the plane
     rank 3  x, y, z    the plane turns into a cube
     rank 4  and time   the cube turns under a far sun, and the ideas can be
                        run back and forward in the order they were added

   Nothing is rebuilt between ranks: nodes slide along one axis at a time,
   and the cube is a rotation of the plane, so each rank grows out of the
   last. The list lives on the server (/api/todo-tensor, server/tensor.py):
   everyone reads it, and only its owner, signed in, can change it. Visitors
   get the same scene with every editing control taken away. list.json is
   the fallback copy when the server can't be reached. The page always
   opens on the closed point with the panel shut, unless it is opened from a
   copied link, which carries a rank and an idea. */

(() => {
  'use strict';

  const API = '/api/todo-tensor';
  const SEED = '/todo-tensor/list.json';
  const DRAFT = 'todo-tensor:draft';     // the owner's changes, kept here until the server has them
  const LEGACY = ['todo-tensor:v2', 'todo-tensor:v1'];   // lists saved in a browser before there was a server
  const LENS = 'todo-tensor:lens';        // this browser's show/sort choice, a view only
  const SAVE_MS = 600;                    // a pause this long after a change sends it
  const MAX_RANK = 3;                     // parameters, one to each axis of space
  const TIME_RANK = 4;                    // one more: time, which has no parameter of its own
  const NEW_TEXT = 'New idea';
  const MAX_PLAN = 20000;                 // letters in an idea's plan (server/tensor.py keeps the same)
  const BULLET = '• ';
  const BULLET_RE = /^(\s*)(?:•|-|\*)(?:\s+|$)/;   // a line that is a bullet point: "• ", "- " or "* "

  const FONT = '"Bricolage Grotesque", sans-serif';
  const FONT_LABEL = `13px ${FONT}`;
  const FONT_CAPS = `600 11px ${FONT}`;
  const CAPS_SPACING = '0.18em';

  // The picture
  const HUD_H = 56;          // px kept clear at the top for the rank line, and at the bottom at rank 0
  const TRAY_H = 112;        // px kept clear at the bottom for the tray, from rank 1 up
  const EDGE = 60;           // px the axes stay short of the two sides, in all
  const CLUSTER_PX = 34;     // least spacing between nodes in the opened cell
  const CLUSTER_MAX = 64;    // most
  const GOLDEN = 2.39996323; // the golden angle in radians: each node in the cluster turns this much further
  const SWARM_R = 5;         // px: half the distance two dots keep on the line
  const DOT = 3;             // px radius of a node, flat (ranks 0 to 2)
  const BALL = 0.03;         // radius of a node at rank 3, as a share of the cube's half-width…
  const BALL_MIN = 4.5;      // …in px, never smaller
  const BALL_MAX = 7.5;      // …nor larger
  const NEAR_MAX = 1.6;      // a node close to the eye grows no more than this
  const LIGHT = [-0.34, 0.72, 0.6];   // where the light on the balls comes from, in the cube's own axes: above, left and in front as rank 3 opens
  const LIGHT_FRONT = 0.3;   // it never goes further behind the cube than this, or every ball would show its dark side
  // How bright a ball is, from its brightest spot to the far edge. The dark
  // side stops at gray: on black, a black side would leave slivers.
  const SHADE = [[0, 1], [0.2, 0.95], [0.45, 0.76], [0.62, 0.52], [0.78, 0.3], [1, 0.24]];
  const LABEL_MAX = 44;      // letters of an idea shown beside its dot
  const LABEL_MIN = 8;       // fewer letters than this say nothing, so no label at all
  const DIST = 2.4;          // camera distance, world units, once perspective is on
  const PERSP = 0.5;         // how much of that perspective the cube shows
  const ZOOM_MIN = 0.5;
  const ZOOM_MAX = 1.6;
  const CUBE_VIEW = { yaw: -0.6, pitch: 0.4, zoom: 0.8 };
  const FACES = {
    xy: { yaw: 0, pitch: 0 },
    xz: { yaw: 0, pitch: -Math.PI / 2 },
    yz: { yaw: Math.PI / 2, pitch: 0 },
  };

  // Time (rank 4). One clock turns the cube and carries the sun, at two speeds:
  // the cube's turn is its day, the sun's crossing its year.
  const STEP_S = 1.8;                     // seconds from one idea to the next, from rest to rest
  const STEP_TURN = Math.PI * 2 / 3;      // radians the cube turns on the way
  const TURN_MAX = 3;                     // radians a second, the most the cube turns however long a button is held
  const IDLE_TURN = Math.PI * 2 / 90;     // radians a second when nothing is pressed
  const SUN_PER_TURN = 0.1;               // how much of the screen the sun crosses in one turn of the cube
  const SUN_START = 0.82;                 // where it stands in the present, across the screen: going back has the whole page to cross
  const DAWN_S = 4;                       // seconds of the opening sweep: fast, then slowing to the idle turn
  const DAWN_TURN = Math.PI * 2;          // radians the cube turns in it: once round, back to how it stood
  const SUN_SIZE = 0.019;                 // radius of its disc, as a share of the scene's shorter side…
  const SUN_MIN = 11;                     // …in px, never smaller: always bigger than any node
  const SUN_MAX = 18;                     // …nor larger
  const SUN_GLOW = 14;                    // the reach of its glow, in radii of its disc
  const GROW_FROM = 0.4;                  // how far through a step an idea starts to come in
  const NAME_MS = 1600;                   // how long its name stays after the step
  const HOLD_MS = 400;                    // a button down this long is held, not tapped
  const HOLD_FAST = 2500;                 // …and this long, it starts to go faster
  const HOLD_STEP_MS = 500;               // with motion reduced, a held button brings the next idea this often
  const CALM_MS = 30;                     // ms between paints while only the idle turn is on: 30 a second is plenty for it

  // The hand
  const HIT_CELL = 18;       // px: how near the closed point counts as on it
  const HIT_NODE = 11;       // px: how near a node counts as on it
  const DRAG_PX = 4;         // px moved before a press is a drag
  const ORBIT = 0.006;       // radians per px when turning the cube
  const PITCH_MAX = 1.55;    // radians: the cube never quite turns over
  const WHEEL = 0.0015;      // zoom per px of wheel
  const TAP_MS = 350;        // two taps on empty space this close together…
  const TAP_PX = 20;         // …and this near each other add an idea there

  // The rank dial
  const DIAL_TURN = 0.42;            // radians round the wheel from one rank to the next
  const DIAL_LIT = [1, 0.34, 0.16, 0];   // how bright a rank is, by its distance from the front
  const DIAL_FLICK = 140;            // ms of its own speed the dial rolls on after a flick
  const DIAL_GIVE = 0.22;            // how far, in ranks, it gives when pulled past either end
  const WHEEL_FIRST = 30;            // px of wheel that turn it one rank…
  const WHEEL_NEXT = 400;            // …and px more for each rank after that, in one scroll
  const WHEEL_REST = 180;            // ms without a wheel event ends the scroll

  const $ = (id) => document.getElementById(id);
  const space = document.querySelector('.tt-space');
  const scene = $('tt-scene');
  const canvas = $('tt-canvas');
  const ctx = canvas.getContext('2d');
  const rankBtns = [...document.querySelectorAll('.tt-rank-btn')];
  const dial = $('tt-dial');
  const dialRows = [...dial.querySelectorAll('.tt-dial-row')];
  const facesBox = $('tt-faces');
  const faceBtns = [...facesBox.querySelectorAll('.tt-face')];
  const panelToggle = $('tt-panel-toggle');
  const tray = $('tt-tray');
  const timeBox = $('tt-time');
  const timeCount = $('tt-time-count');
  const timeBtns = [...timeBox.querySelectorAll('.tt-time-btn')];
  const trayLabel = $('tt-tray-label');
  const trayNodes = $('tt-tray-nodes');
  const card = $('tt-card');
  const paramsBox = $('tt-params');
  const paramRows = $('tt-param-rows');
  const paramsNote = $('tt-params-note');
  const paramAdd = $('tt-param-add');
  const list = $('tt-list');
  const form = $('tt-add');
  const input = $('tt-new');
  const count = $('tt-count');
  const sortSel = $('tt-sort');
  const sortDir = $('tt-sort-dir');
  const filterBtns = [...document.querySelectorAll('.tt-filter[data-filter]')];
  const empty = $('tt-empty');
  const status = $('tt-status');
  const live = $('tt-live');
  const toast = $('tt-toast');
  const toastMsg = $('tt-toast-msg');
  const undoBtn = $('tt-undo');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const coarse = window.matchMedia('(hover: none)');   // a finger, so no keyboard pops up uninvited
  const narrow = window.matchMedia('(max-width: 760px)');   // the panel is a sheet over the scene


  const state = { params: [], items: [] };
  let rank = 0;
  let open = false;        // rank 0: the cell has been opened into its cluster
  let focusId = null;
  let hoverId = null;      // a node id, or 'cell' over the closed point
  let face = null;         // 'xy' | 'xz' | 'yz' while the cube is seen square on
  let panelOpen = false;   // the panel starts shut: the page opens on the point alone
  // what the list and scene show and in what order (Show and sort, below)
  const lens = { filter: 'all', sort: 'mine', desc: true };
  {
    const v = readStore(LENS);
    if (v && typeof v === 'object') {
      if (['all', 'open', 'done'].includes(v.filter)) lens.filter = v.filter;
      if (typeof v.sort === 'string' && v.sort) lens.sort = v.sort;
      lens.desc = v.desc !== false;
    }
  }
  let booting = true;      // while the page is being set up, every move is instant
  let editable = false;    // signed in as the owner, with the server's copy loaded
  let owner = false;       // this browser holds the owner's sign-in
  let csrf = null;         // the token every save carries
  let rev = null;          // the server revision the list on screen was loaded from or saved as
  let savedAt = null;      // when that revision was saved
  let fromServer = false;  // false: the server couldn't be reached and list.json is on show
  let toastTimer = 0;
  let plansOk = false;     // the server keeps plans (an older one would drop them unseen)
  let planId = null;       // the idea whose plan is open in the card: the card is large while it is
  let planEdit = false;    // …and being written, not read
  let planBefore = null;   // the plan as it was when opened, so closing knows whether anything changed
  let planFlash = null;    // { id, timer }: the small card says how the save went, for a moment after closing
  let saveTrouble = false; // the last save didn't reach the server

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const round3 = (v) => Math.round(v * 1000) / 1000;

  /* ── Data ── */

  const uid = () =>
    (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2);

  const word = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 40) : '');

  // Accepts { params, items } (the v2 file), { items } or a bare array of
  // items (the v1 file, which only ever lived in this browser), and drops
  // anything malformed.
  function clean(raw) {
    const params = [];
    const seenP = new Set();
    for (const p of (raw && Array.isArray(raw.params)) ? raw.params : []) {
      if (!p || typeof p !== 'object') continue;
      const id = typeof p.id === 'string' && p.id ? p.id : 'p' + (params.length + 1);
      if (seenP.has(id)) continue;
      seenP.add(id);
      params.push({ id, left: word(p.left), right: word(p.right) });
    }

    const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
    const seen = new Set();
    const items = [];
    for (const x of arr) {
      if (!x || typeof x.text !== 'string' || !x.text.trim()) continue;
      let id = typeof x.id === 'string' && x.id ? x.id : uid();
      if (seen.has(id)) id = uid();
      seen.add(id);
      const scores = {};
      if (x.scores && typeof x.scores === 'object' && !Array.isArray(x.scores)) {
        for (const k in x.scores) if (isNum(x.scores[k])) scores[k] = clamp(x.scores[k], -1, 1);
      }
      const item = { id, text: x.text.trim().slice(0, 300), done: !!x.done, scores };
      if (typeof x.plan === 'string' && x.plan.trim()) item.plan = x.plan.slice(0, MAX_PLAN);
      if (typeof x.added === 'string' && !isNaN(Date.parse(x.added))) item.added = x.added.slice(0, 40);
      items.push(item);
    }
    return { params, items };
  }

  function readStore(key) {
    try {
      const s = localStorage.getItem(key);
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  }

  function dropStore(key) {
    try { localStorage.removeItem(key); } catch { /* nothing kept */ }
  }

  // A list this browser saved before the server existed, if any.
  function readLegacy() {
    for (const k of LEGACY) {
      const v = readStore(k);
      if (v) return clean(v);
    }
    return null;
  }

  async function api(path, opts = {}) {
    const headers = {};
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (csrf && opts.method && opts.method !== 'GET') headers['X-Tensor-CSRF'] = csrf;
    const r = await fetch(API + path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: 'same-origin',
      cache: 'no-store',
    });
    let data = null;
    try { data = await r.json(); } catch { /* not JSON */ }
    return { status: r.status, ok: r.ok, data };
  }

  // The list from the server, or null when it can't be reached.
  async function readRemote() {
    try {
      const r = await api('/list');
      if (!r.ok || !r.data || !r.data.list) return null;
      return { list: clean(r.data.list), rev: r.data.rev, savedAt: r.data.saved_at };
    } catch {
      return null;
    }
  }

  async function readSeed() {
    try {
      const r = await fetch(SEED, { cache: 'no-cache' });
      return r.ok ? clean(await r.json()) : clean(null);
    } catch {
      return clean(null);
    }
  }

  // Blank parameters at the tail (unnamed, holding no values) are left out,
  // so opening rank 3 just to look around leaves no trace in the saved copy.
  function payload() {
    const used = new Set();
    for (const it of state.items) for (const k in it.scores) used.add(k);
    const params = state.params.slice();
    while (params.length) {
      const p = params[params.length - 1];
      if (p.left || p.right || used.has(p.id)) break;
      params.pop();
    }
    return { version: 2, params, items: state.items };
  }

  const itemMap = new Map();   // id → item, rebuilt whenever the items change (syncNodes)
  const byId = (id) => itemMap.get(id);
  const indexOf = (id) => state.items.findIndex((i) => i.id === id);
  const dims = () => Math.min(rank, MAX_RANK);   // how many axes are drawn
  const shownParams = () => state.params.slice(0, dims());
  const canPlace = () => editable && rank !== TIME_RANK;   // an idea moved in the past would move today
  const isPlaced = (item) => shownParams().every((p) => isNum(item.scores[p.id]));

  // The parameter a control belongs to: a row in the panel or a slider in the list.
  const paramOf = (el) => {
    const host = el.closest('[data-param]');
    return host ? state.params.find((p) => p.id === host.dataset.param) : null;
  };

  function newParam() {
    let k = state.params.length + 1;
    while (state.params.some((p) => p.id === 'p' + k)) k++;
    return { id: 'p' + k, left: '', right: '' };
  }

  function ensureParams(n) {
    while (state.params.length < Math.min(n, MAX_RANK)) state.params.push(newParam());
  }

  /* ── The address ──
     #rank=2&idea=<id>, from "Copy link to this view", opens the page there.
     It is read once and then dropped, so a reload opens on the closed point
     like any other visit. The list itself never rides in the address: what
     the page shows is always the owner's list. */

  function takeHash() {
    const q = new URLSearchParams(location.hash.slice(1));
    if (q.has('rank') || q.has('idea')) history.replaceState(null, '', location.pathname + location.search);
    return q;
  }

  function hashFor() {
    const q = new URLSearchParams();
    if (rank) q.set('rank', String(rank));
    if (focusId) q.set('idea', focusId);
    return q.toString();
  }

  const shareLink = () => location.origin + location.pathname + (hashFor() ? '#' + hashFor() : '');

  /* ── Saving, and one step back ──
     Every save remembers the payload before it. Cmd/Ctrl+Z swaps the two, so
     pressing it again redoes. Typing a pole word is one change, not one per
     letter: saves that share a merge key keep the same step back.

     A change is kept in this browser at once (the draft), then sent to the
     server after a short pause, so a burst of changes is one request. The
     draft goes once the server has it. If the save fails, the draft stays
     and the page says why. */

  let lastSaved = '';      // the payload as last written
  let undoJSON = null;     // the payload before the latest change
  let mergeKey = null;
  let undone = false;

  let saveTimer = 0;
  let saving = false;      // a request is out

  function keepDraft() {
    try { localStorage.setItem(DRAFT, JSON.stringify({ rev, list: payload() })); } catch { /* the server copy is what counts */ }
  }

  function persist() {
    lastSaved = JSON.stringify(payload());
    if (!editable) return;
    keepDraft();
    setStatus('Saving…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(push, SAVE_MS);
  }

  async function push() {
    clearTimeout(saveTimer);
    if (!editable) return;
    if (saving) return;      // what is on screen is compared with what was sent once it lands
    saving = true;
    const sent = lastSaved;
    let r;
    try {
      r = await api('/list', { method: 'PUT', body: { rev, list: JSON.parse(sent) } });
    } catch {
      r = { status: 0 };
    }
    saving = false;
    saveTrouble = !r.ok;
    if (r.ok) {
      rev = r.data.rev;
      savedAt = r.data.saved_at;
      confirmed = sent;
      if (lastSaved === sent) { dropStore(DRAFT); setStatus(savedNote()); }
      else { keepDraft(); push(); }
      return;
    }
    if (r.status === 409) {
      // saved from another device since this page loaded: say so, and let
      // the owner pick which version stands
      const theirs = r.data;
      setStatus('This list was changed on another device since this page loaded, so this change wasn’t saved.', [
        ['Show the other version', () => adopt(theirs, { keepUndo: true })],
        ['Keep this one', () => { rev = theirs.rev; push(); }],
      ]);
      return;
    }
    if (r.status === 401) {
      signedOut('You were signed out, so this change wasn’t saved yet. It’s kept in this browser: sign in again to save it.');
      return;
    }
    const down = r.status === 0 || r.status >= 500;
    setStatus(down
      ? 'The server couldn’t be reached. This change is kept in this browser and will be sent again.'
      : `The server refused this change${r.data && r.data.error ? ` (${r.data.error})` : ''}. It’s kept in this browser.`,
    [['Try again', () => push()]]);
    if (down) saveTimer = setTimeout(push, 8000);
  }

  function save(merge) {
    if (!editable) return;
    const prev = lastSaved;
    persist();
    if (lastSaved === prev) return;   // nothing changed
    if (!merge || merge !== mergeKey) undoJSON = prev;
    mergeKey = merge || null;
    undone = false;
  }

  function undo() {
    if (!editable) return;
    if (!undoJSON) { announce('Nothing to undo'); return; }
    let data;
    try { data = clean(JSON.parse(undoJSON)); } catch { undoJSON = null; return; }
    const cur = lastSaved;
    const before = state.params.length;
    Object.assign(state, data);
    undoJSON = cur;
    mergeKey = null;
    undone = !undone;
    persist();
    hideToast();
    // a parameter came or went: the rank follows it
    if (state.params.length !== before) {
      const r = Math.min(MAX_RANK, state.params.length);
      if (r !== dims()) setRank(r);
    }
    ensureParams(rank);
    renderParams();
    redraw(400);
    announce(undone ? 'Undid the last change. Press again to redo it.' : 'Redone.');
  }

  /* ── Tweens: small timed steps that share one animation frame ──
     Each tween has a tag; a new one with the same tag replaces the old. The
     frame loop only paints when a tween moved or something asked for a
     paint, so a tween waiting out its delay costs nothing. */

  const tweens = new Map();
  let rafId = 0;
  let dirty = false;
  let painted = 0;           // when the last paint was
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const linear = (t) => t;

  function tween(o) {
    const instant = reduced.matches || booting;
    const tw = { ...o, t0: performance.now() + (instant ? 0 : o.delay || 0), dur: instant ? 0 : o.dur };
    tweens.set(o.tag, tw);
    schedule();
    return tw;
  }

  const cancel = (tag) => tweens.delete(tag);
  const running = (tag) => tweens.has(tag);

  // One value moving from where it is to somewhere else. It takes the place of
  // any move with the same tag, also when it is there already: a move still
  // waiting out its delay would otherwise set off later and undo this one.
  function slide(tag, from, to, dur, delay, set, done) {
    if (from === to) { cancel(tag); return; }
    tween({ tag, dur, delay, step: (t) => set(from + (to - from) * t), done });
  }

  function schedule() {
    if (!rafId) rafId = requestAnimationFrame(frame);
  }

  // Something other than a tween changed: paint on the next frame.
  function kick() {
    dirty = true;
    schedule();
  }

  function frame(now) {
    rafId = 0;
    let stepped = false;
    for (const tw of tweens.values()) {
      if (now < tw.t0) continue;
      const t = tw.dur > 0 ? Math.min(1, (now - tw.t0) / tw.dur) : 1;
      tw.step((tw.ease || easeOut)(t), t);
      stepped = true;
      if (t >= 1) {
        if (tweens.get(tw.tag) === tw) tweens.delete(tw.tag);
        if (tw.done) tw.done();
      }
    }
    const pace = tickTime(now);
    if (stepped || dirty || drag || pace === BUSY || (pace === CALM && now - painted >= CALM_MS)) {
      dirty = false;
      painted = now;
      draw();
    }
    if (tweens.size || drag || pace) schedule();
  }

  /* ── Scene: the view, the camera, the nodes ── */

  const view = { w: 0, h: 0, cx: 0, cy: 0, S: 1, dpr: 1, avail: 0, bottom: HUD_H, trayRect: null };
  const cam = { yaw: 0, pitch: 0, persp: 0, zoom: 1 };
  const axisA = [0, 0, 0];   // how far each axis has faded in
  let labelMix = 1;          // labels fade out while nodes move, back in when they settle
  let ballMix = 0;           // 0: nodes are flat dots, 1: balls
  let sunMix = 0;            // how far the sun has faded in
  let pulse = -1;            // the one-time ring around the closed cell

  const nodes = new Map();   // id → node

  function syncNodes() {
    itemMap.clear();
    for (const item of state.items) {
      itemMap.set(item.id, item);
      let n = nodes.get(item.id);
      if (!n) {
        n = { id: item.id, item, pos: [0, 0, 0], from: [0, 0, 0], to: [0, 0, 0], alpha: 0, shown: false, tray: false, sx: 0, sy: 0, sz: 0, k: 1, r: DOT, grow: 1 };
        nodes.set(item.id, n);
      }
      n.item = item;
    }
    for (const id of nodes.keys()) if (!itemMap.has(id)) nodes.delete(id);
    if (focusId && !itemMap.has(focusId)) setFocus(null, true);   // the open idea is gone
  }

  // World → camera space: turn around y (yaw), then around x (pitch).
  function rot([x, y, z]) {
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
  }

  function unrot([x1, y2, z2]) {
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const y = y2 * cp + z2 * sp, z1 = -y2 * sp + z2 * cp;
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    return [x1 * cy - z1 * sy, y, x1 * sy + z1 * cy];
  }

  const kOf = (z2) => 1 + cam.persp * (DIST / (DIST - z2) - 1);

  function project(p) {
    const [x1, y2, z2] = rot(p);
    const k = kOf(z2);
    return { x: view.cx + x1 * view.S * k, y: view.cy - y2 * view.S * k, z: z2, k };
  }

  // Screen → world, in the plane facing the camera at depth z2.
  function unproject(px, py, z2 = 0) {
    const k = kOf(z2);
    return unrot([(px - view.cx) / (view.S * k), (view.cy - py) / (view.S * k), z2]);
  }

  const axisPoint = (a, s) => [a === 0 ? s : 0, a === 1 ? s : 0, a === 2 ? s : 0];

  const scale = () => 0.42 * Math.min(view.w - EDGE, view.avail) * cam.zoom;

  // The picture is centred between what is kept clear above (the rank line)
  // and below: the tray from rank 1 up, the same as above at rank 0, so the
  // closed point sits dead centre.
  function layoutView() {
    view.avail = Math.max(120, view.h - HUD_H - view.bottom);
    view.cx = view.w / 2;
    view.cy = HUD_H + view.avail / 2;
    view.S = scale();
  }

  function reserveTo(px, dur) {
    slide('reserve', view.bottom, px, dur, 0, (v) => { view.bottom = v; layoutView(); }, retarget);
  }

  // Where the tray is, measured once per change rather than once per frame.
  function measureTray() {
    const el = !timeBox.hidden ? timeBox : tray;   // at rank 4 the time controls sit there
    if (el.hidden) { view.trayRect = null; return; }
    const t = el.getBoundingClientRect(), s = scene.getBoundingClientRect();
    view.trayRect = { x: t.left - s.left, y: t.top - s.top - 6, w: t.width, h: t.height + 6 };
  }

  function resize() {
    const r = scene.getBoundingClientRect();
    if (!r.width || !r.height) return;
    view.w = r.width;
    view.h = r.height;
    view.dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(view.w * view.dpr);
    canvas.height = Math.round(view.h * view.dpr);
    layoutView();
    measureTray();
    measureDial();
    cardKey = null;
    retarget();
    draw();
  }

  /* ── Layout: where every node belongs at this rank ── */

  // The accurate-beeswarm idea: each value stays exact along the line, and a
  // dot that would overlap one already placed moves sideways by the least
  // that frees it.
  function swarm(xs, r) {
    const order = xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b]);
    const placed = [];
    const ys = new Array(xs.length).fill(0);
    const d2 = 4 * r * r;
    for (const i of order) {
      const x = xs[i];
      const cands = [0];
      for (const p of placed) {
        const dx = x - p.x;
        if (dx * dx < d2) {
          const h = Math.sqrt(d2 - dx * dx);
          cands.push(p.y + h, p.y - h);
        }
      }
      cands.sort((a, b) => Math.abs(a) - Math.abs(b));
      let y = 0;
      for (const c of cands) {
        if (placed.every((p) => (x - p.x) ** 2 + (c - p.y) ** 2 >= d2 - 1e-6)) { y = c; break; }
      }
      placed.push({ x, y });
      ys[i] = y;
    }
    return ys;
  }

  function targets() {
    const out = new Map();
    const hide = (it) => out.set(it.id, { to: null, tray: false, hidden: true });
    if (rank === 0) {
      const shown = viewItems();   // the spiral starts from the top of the list as it is sorted
      for (const it of state.items) if (!passes(it)) hide(it);
      const n = shown.length;
      // a sunflower spiral: evenly packed, no physics needed. A short list
      // spreads wide enough for its labels, a long one packs tighter, and
      // the outer ring always stays inside the picture.
      let gap = clamp(420 / Math.sqrt(n + 1), CLUSTER_PX, CLUSTER_MAX);
      if (n > 1) gap = Math.max(10, Math.min(gap, (Math.min(view.avail, view.w - EDGE) / 2 - 40) / Math.sqrt(n - 1)));
      shown.forEach((it, i) => {
        let to = [0, 0, 0];
        if (open) {
          const r = (gap * Math.sqrt(i)) / view.S;
          const a = i * GOLDEN;
          to = [r * Math.cos(a), r * Math.sin(a), 0];
        }
        out.set(it.id, { to, tray: false });
      });
      return out;
    }
    const ps = shownParams();
    for (const it of state.items) if (!passes(it)) hide(it);
    const placed = state.items.filter((it) => passes(it) && isPlaced(it));
    const ys = rank === 1 ? swarm(placed.map((it) => it.scores[ps[0].id] * view.S), SWARM_R) : null;
    placed.forEach((it, i) => {
      out.set(it.id, {
        to: [
          it.scores[ps[0].id],
          rank >= 2 ? it.scores[ps[1].id] : ys[i] / view.S,
          rank >= 3 ? it.scores[ps[2].id] : 0,
        ],
        tray: false,
      });
    });
    for (const it of state.items) if (!out.has(it.id)) out.set(it.id, { to: null, tray: true });
    return out;
  }

  function fadeNode(n, to) {
    slide('a:' + n.id, n.alpha, to, 400, 0, (v) => { n.alpha = v; });
  }

  // win: for each axis, the slice of the move during which it travels.
  function relayout({ instant = false, dur = 600, delay = 0, win = [[0, 1], [0, 1], [0, 1]] } = {}) {
    syncNodes();
    syncArrivals();
    const tg = targets();
    for (const [id, n] of nodes) {
      const t = tg.get(id);
      n.tray = t.tray;
      if (n.tray || t.hidden) {
        if (n.shown) {
          n.shown = false;
          if (instant || booting) { cancel('a:' + n.id); n.alpha = 0; } else fadeNode(n, 0);
        }
        continue;
      }
      n.to = t.to;
      if (!n.shown) {
        n.shown = true;
        n.pos = t.to.slice();
        fadeNode(n, 1);
      }
      n.from = n.pos.slice();
    }
    cancel('motion');
    cancel('glide');
    cancel('label');
    if (instant || reduced.matches || booting) {
      for (const n of nodes.values()) if (n.shown) n.pos = n.to.slice();
      labelMix = 1;
    } else {
      tween({
        tag: 'motion', dur, delay, ease: linear,
        step: (t) => {
          for (const n of nodes.values()) {
            if (!n.shown) continue;
            for (let a = 0; a < 3; a++) {
              const [s, e] = win[a];
              const u = e > s ? clamp((t - s) / (e - s), 0, 1) : 1;
              n.pos[a] = n.from[a] + (n.to[a] - n.from[a]) * easeOut(u);
            }
          }
        },
      });
      tween({
        tag: 'label', dur, delay, ease: linear,
        step: (t) => { labelMix = t < 0.15 ? 1 - t / 0.15 : t < 0.75 ? 0 : (t - 0.75) / 0.25; },
      });
    }
    renderTray();
    kick();
  }

  // On resize only the pixel-based parts of the layout change (the cluster
  // spacing, the swarm), so the goals move but a move in flight is kept.
  function retarget() {
    const tg = targets();
    const moving = running('motion');
    for (const [id, n] of nodes) {
      const t = tg.get(id);
      if (!t || t.tray || t.hidden || !n.shown) continue;
      n.to = t.to;
      if (!moving) n.pos = t.to.slice();
    }
    kick();
  }

  /* ── Drawing ── */

  const widths = new Map();   // text → px, measured once per font

  function setFont(capsFont) {
    ctx.font = capsFont ? FONT_CAPS : FONT_LABEL;
    ctx.letterSpacing = capsFont ? CAPS_SPACING : '0px';
  }

  function textW(s, capsFont = false) {
    const key = (capsFont ? 'c|' : 'l|') + s;
    let w = widths.get(key);
    if (w === undefined) {
      setFont(capsFont);
      w = ctx.measureText(s).width;
      widths.set(key, w);
    }
    return w;
  }

  const labelOf = (text) => (text.length > LABEL_MAX ? text.slice(0, LABEL_MAX - 1).trimEnd() + '…' : text);
  const fmt = (v) => (v < 0 ? '−' : '+') + Math.abs(v).toFixed(2);

  let drawn = [];   // nodes in the order they were painted, far to near

  function draw() {
    const { w, h, dpr } = view;
    if (!w) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';

    drawSun();   // behind everything

    // axes
    for (let a = 0; a < 3; a++) {
      if (axisA[a] < 0.01) continue;
      const p = project(axisPoint(a, -1)), q = project(axisPoint(a, 1));
      ctx.globalAlpha = 0.16 * axisA[a];
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      ctx.stroke();
    }

    // nodes, projected and sorted far to near
    drawn = [];
    lightBalls();
    const size = nodeSize();
    for (const n of nodes.values()) {
      if (n.alpha < 0.01 && !n.shown) continue;
      const p = project(n.pos);
      n.sx = p.x; n.sy = p.y; n.sz = p.z; n.k = p.k;
      n.r = size * clamp(p.k, 0.5, NEAR_MAX) * n.grow;
      drawn.push(n);
    }
    drawn.sort((a, b) => a.sz - b.sz);

    const closed = rank === 0 && !open && !running('motion');
    const dimOthers = !!focusId;
    const poles = polePositions();

    if (closed) {
      // every node is in the same place: one point
      ctx.globalAlpha = 1;
      dot(view.cx, view.cy, DOT, false);
      if (pulse >= 0) {
        ctx.globalAlpha = (1 - pulse) * 0.34;
        ring(view.cx, view.cy, DOT + pulse * 26);
      }
      if (hoverId === 'cell') {
        ctx.globalAlpha = 0.34;
        caps(`${state.items.length} ${state.items.length === 1 ? 'idea' : 'ideas'}`, view.cx, view.cy + 20, 'center', 'top');
      }
    } else {
      const key = hoverId && hoverId !== 'cell' ? hoverId : focusId;
      if (rank >= 3 && key) {
        const n = nodes.get(key);
        if (n && n.shown && n.grow > 0.5) dropLines(n);
      }
      for (const n of drawn) {
        if (n.grow < 0.02) continue;   // not here yet, at this point in time
        const isKey = n.id === focusId || n.id === hoverId || (drag && drag.id === n.id);
        ctx.globalAlpha = n.alpha * (dimOthers && !isKey ? 0.34 : 1);
        if (n.id === focusId) {
          mark(n.sx, n.sy, n.r + 1.5, n.item.done, n.alpha);
          ctx.globalAlpha = n.alpha * 0.34;
          ring(n.sx, n.sy, n.r + 6);
        } else {
          mark(n.sx, n.sy, n.id === hoverId ? n.r + 1 : n.r, n.item.done, n.alpha);   // the hovered one swells a little
        }
      }
      drawLabels(poles);
    }

    drawPoles(poles);

    // a node on the move: the ghost of one carried out of the tray, and
    // under either kind, the values it will take where it is now
    if (drag && drag.moved && (drag.kind === 'tray' || drag.kind === 'node')) {
      let at = null, pos = null;
      if (drag.kind === 'tray') {
        const item = byId(drag.id);
        const gap = gapOf({ r: size });
        ctx.globalAlpha = 1;
        mark(drag.x, drag.y, size, item && item.done);
        if (item) {
          ctx.globalAlpha = 0.6;
          setFont(false);
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelOf(item.text), drag.x + gap, drag.y);
        }
        at = { x: drag.x + gap, y: drag.y };
        pos = unproject(drag.x, drag.y, 0);
      } else {
        const n = nodes.get(drag.id);
        if (n) { at = { x: n.sx + gapOf(n), y: n.sy }; pos = n.pos; }
      }
      if (at) readout(at.x, at.y, pos);
    }

    ctx.globalAlpha = 1;
    if (!card.hidden) positionCard();
  }

  // The values a carried node is about to take, faint, under its label.
  function readout(x, y, pos) {
    const parts = [];
    shownParams().forEach((p, a) => { if (!(rank === 1 && a > 0)) parts.push(fmt(clamp(pos[a], -1, 1))); });
    if (!parts.length) return;
    ctx.globalAlpha = 0.34;
    setFont(true);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(parts.join('   '), x, y + 9);
    ctx.letterSpacing = '0px';
  }

  function dot(x, y, r, hollow) {
    ctx.beginPath();
    ctx.arc(x, y, hollow ? r - 0.5 : r, 0, Math.PI * 2);
    if (hollow) ctx.stroke(); else ctx.fill();
  }

  /* At rank 3 the dots fill out into small balls lit from one side. The light
     is fixed to the cube, so turning the cube moves the shading round them.
     Every ball shares the same light, so one shading per frame, drawn on a
     ball of radius 1, is scaled to each. */

  let skin = null;   // { solid, glass }, or null while nodes are flat

  const nodeSize = () => DOT + (clamp(view.S * BALL, BALL_MIN, BALL_MAX) - DOT) * ballMix;
  const gapOf = (n) => Math.max(10, n.r + 5);   // px from a node's middle to the words beside it

  // Which way the light comes from, seen from the front. At rank 3 it turns
  // with the cube; at rank 4 it stays with the sun, whatever the cube does. The
  // sun is far behind the cube, which would leave the balls dark on this side,
  // so its light is brought round a little to the front.
  function lightFrom() {
    const unit = (v) => { const l = Math.hypot(...v); return v.map((c) => c / l); };
    const [x, y, z] = rot(LIGHT);
    const own = unit([x, y, Math.max(z, LIGHT_FRONT)]);
    if (!sunMix) return own;
    const s = sunAt(), dx = s.x - view.cx, dy = view.cy - s.y, len = Math.hypot(dx, dy) || 1;
    // out of view, between one side and the other, it passes behind the
    // viewer: its light comes round through the front, with no jump
    const side = 0.85 * (1 - sunOut());
    const sun = [side * dx / len, side * dy / len, Math.sqrt(1 - side * side)];
    return unit(own.map((c, i) => c + (sun[i] - c) * sunMix));
  }

  function lightBalls() {
    skin = null;
    if (ballMix < 0.01) return;
    const [x, y] = lightFrom();
    const hx = x, hy = -y;                        // the brightest spot
    const far = 1 + Math.hypot(hx, hy);           // from there to the edge furthest from it
    const solid = ctx.createRadialGradient(hx, hy, 0, hx, hy, far);
    for (const [at, v] of SHADE) {
      const c = Math.round(255 * (1 - (1 - v) * ballMix));
      solid.addColorStop(at, `rgb(${c}, ${c}, ${c})`);
    }
    // a finished idea is clear glass: its outline, and the light caught on one side
    const glass = ctx.createRadialGradient(hx, hy, 0, hx, hy, far);
    glass.addColorStop(0, `rgba(255, 255, 255, ${0.5 * ballMix})`);
    glass.addColorStop(0.5, 'rgba(255, 255, 255, 0)');
    skin = { solid, glass };
  }

  // A node, flat or round. back: how solidly a ball hides what is behind it,
  // whatever its own brightness, so a dimmed one doesn't show lines through it.
  function mark(x, y, r, done, back = 1) {
    if (!skin) { dot(x, y, r, done); return; }
    const alpha = ctx.globalAlpha;
    ctx.save();
    ctx.globalAlpha = back * ballMix;
    ctx.fillStyle = '#000000';
    dot(x, y, r + 1, false);     // the black edge that keeps overlapping balls apart
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.scale(r, r);
    ctx.fillStyle = done ? skin.glass : skin.solid;
    dot(0, 0, 1, false);
    ctx.restore();
    if (done) ring(x, y, Math.max(0, r - 0.5));
  }

  function ring(x, y, r) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Small capitals, letter-spaced: the pole words, the count on the closed point.
  function caps(text, x, y, align, baseline) {
    setFont(true);
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    ctx.fillText(text.toUpperCase(), x, y);
    ctx.letterSpacing = '0px';
  }

  // Depth cues for one node only: its lines down to the three axis planes,
  // and its shadows where they land. The rest of the picture stays empty.
  function dropLines(n) {
    const [x, y, z] = n.pos;
    const feet = [[x, y, 0], [x, 0, z], [0, y, z]];
    for (const f of feet) {
      const p = project(f);
      ctx.globalAlpha = n.alpha * 0.16;
      ctx.beginPath();
      ctx.moveTo(n.sx, n.sy);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.globalAlpha = n.alpha * 0.34;
      dot(p.x, p.y, 2, false);
    }
  }

  // Dots stand alone at every rank. A name shows only for the one pointed at,
  // the one being carried and, at rank 4, the one arriving or leaving. It goes
  // on whichever side of its dot has more room and nothing in the way.
  function drawLabels(poles) {
    if (labelMix < 0.01) return;
    const named = [];
    for (const id of new Set([hoverId, drag && drag.kind === 'node' ? drag.id : null, passer && passer.id])) {
      const n = id && nodes.get(id);
      if (!n || !n.shown || n.alpha < 0.5) continue;
      if (id === focusId && !card.hidden) continue;   // the card carries its words
      const passing = !!passer && id === passer.id && id !== hoverId;
      if (n.grow < 0.5 && !passing) continue;
      named.push({ n, passing });
    }
    if (!named.length) return;

    const fixed = poles.map((p) => p.rect);
    fixed.push({ x: 0, y: 0, w: view.w, h: HUD_H }, dialRect);                     // the top line
    if (!(narrow.matches && view.trayRect)) fixed.push({ x: 0, y: view.h - 44, w: 130, h: 44 });   // the name
    if (view.trayRect) fixed.push(view.trayRect);
    const rects = fixed.slice();
    setFont(false);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    for (const { n, passing } of named) {
      ctx.globalAlpha = labelMix * n.alpha * (n.item.done ? 0.7 : 1) * (passing ? passer.alpha : 1);
      const full = labelOf(n.item.text);
      if (rank === 1) {
        // above the line, centred on its dot, so it never runs along the line over the other dots
        const t = fit(full, view.w - 24), tw = textW(t);
        if (t) ctx.fillText(t, clamp(n.sx - tw / 2, 12, view.w - 12 - tw), n.sy - 18);
        continue;
      }
      // it stops short of the fixed words, and runs over them only when it can't fit otherwise
      const fw = textW(full), gap = gapOf(n);
      const roomTo = (side) => {
        const all = side === 'right' ? view.w - 12 - (n.sx + gap) : n.sx - gap - 12;
        let room = all;
        for (const o of fixed) {
          if (o.y > n.sy + 8 || o.y + o.h < n.sy - 8) continue;
          if (side === 'right' && o.x > n.sx) room = Math.min(room, o.x - 6 - (n.sx + gap));
          if (side === 'left' && o.x + o.w < n.sx) room = Math.min(room, n.sx - gap - (o.x + o.w + 6));
        }
        return fw > room ? all : room;
      };
      const room = { left: roomTo('left'), right: roomTo('right') };
      let sides = room.right >= room.left ? ['right', 'left'] : ['left', 'right'];
      if (passing) {
        // the cube is sweeping round: its name keeps to one side while that side can hold it
        if (!passer.side || room[passer.side] < fw) passer.side = sides[0];
        sides = [passer.side];
      }
      let pick = null;
      for (const side of sides) {
        const t = room[side] < 40 ? '' : fit(full, room[side]);
        if (!t) continue;
        const w = textW(t);
        const rect = { x: side === 'right' ? n.sx + gap : n.sx - gap - w, y: n.sy - 8, w, h: 16 };
        const blocked = rects.some((o) => overlap(rect, o)) || drawn.some((o) => {
          const m = o.r + 2;
          return o !== n && o.shown && o.grow > 0.5 && o.sx > rect.x - m && o.sx < rect.x + w + m && o.sy > rect.y - m && o.sy < rect.y + 16 + m;
        });
        if (!pick || !blocked) pick = { t, rect };
        if (!blocked) break;
      }
      if (!pick) continue;
      rects.push(pick.rect);
      ctx.fillText(pick.t, pick.rect.x, n.sy);
    }
  }

  const overlap = (a, b) => a.x < b.x + b.w + 6 && a.x + a.w + 6 > b.x && a.y < b.y + b.h + 2 && a.y + a.h + 2 > b.y;

  const fitCache = new Map();

  // The longest start of s, with an ellipsis, that fits the room. Cached by
  // 8px steps of room, and fitted to the step's floor so nothing overruns.
  function fit(s, room) {
    if (textW(s) <= room) return s;
    const bucket = Math.floor(room / 8) * 8;
    const key = s + '|' + bucket;
    let out = fitCache.get(key);
    if (out !== undefined) return out;
    let lo = 0, hi = s.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (textW(s.slice(0, mid).trimEnd() + '…') <= bucket) lo = mid; else hi = mid - 1;
    }
    out = lo >= LABEL_MIN ? s.slice(0, lo).trimEnd() + '…' : '';
    fitCache.set(key, out);
    return out;
  }

  // The pole words sit just past each axis end, on the side the axis points
  // to; in the cube they face the camera wherever it turns. None is let run
  // off the sides of the picture.
  function polePositions() {
    const out = [];
    for (let a = 0; a < 3; a++) {
      const p = state.params[a];
      if (axisA[a] < 0.01 || !p) continue;
      for (const s of [-1, 1]) {
        const text = (s < 0 ? p.left : p.right).toUpperCase();
        if (!text) continue;
        const e = project(axisPoint(a, s)), f = project(axisPoint(a, s * 1.3));
        let dx = f.x - e.x, dy = f.y - e.y;
        const len = Math.hypot(dx, dy);
        if (len < 1) continue;   // this axis points straight at the camera
        dx /= len; dy /= len;
        const horiz = Math.abs(dx) > Math.abs(dy);
        const align = horiz ? (dx > 0 ? 'left' : 'right') : 'center';
        const baseline = horiz ? 'middle' : (dy > 0 ? 'top' : 'alphabetic');
        let x = e.x + dx * 14;
        const y = e.y + dy * 14;
        const w = textW(text, true);
        const rect = {
          x: align === 'left' ? x : align === 'right' ? x - w : x - w / 2,
          y: baseline === 'middle' ? y - 6 : baseline === 'top' ? y : y - 11,
          w, h: 12,
        };
        const shift = rect.x < 12 ? 12 - rect.x : rect.x + w > view.w - 12 ? view.w - 12 - (rect.x + w) : 0;
        rect.x += shift;
        x += shift;
        out.push({ text, x, y, align, baseline, alpha: 0.34 * axisA[a], rect });
      }
    }
    return out;
  }

  function drawPoles(poles) {
    for (const p of poles) {
      ctx.globalAlpha = p.alpha;
      caps(p.text, p.x, p.y, p.align, p.baseline);
    }
  }

  /* ── Camera ── */

  function camTo(to, dur, delay = 0) {
    const from = { yaw: cam.yaw, pitch: cam.pitch, zoom: cam.zoom };
    let dyaw = (to.yaw ?? from.yaw) - from.yaw;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));   // the short way round
    const dpitch = (to.pitch ?? from.pitch) - from.pitch;
    const dzoom = (to.zoom ?? from.zoom) - from.zoom;
    tween({
      tag: 'cam', dur, delay, ease: easeInOut,
      step: (t) => {
        cam.yaw = from.yaw + dyaw * t;
        cam.pitch = from.pitch + dpitch * t;
        if (dzoom) { cam.zoom = from.zoom + dzoom * t; view.S = scale(); }
      },
    });
  }

  const perspTo = (to, dur, delay = 0) => slide('persp', cam.persp, to, dur, delay, (v) => { cam.persp = v; });
  const ballTo = (to, dur, delay = 0) => slide('ball', ballMix, to, dur, delay, (v) => { ballMix = v; });
  const sunTo = (to, dur, delay = 0) => slide('sun', sunMix, to, dur, delay, (v) => { sunMix = v; });
  const axisTo = (a, to, dur, delay = 0) => slide('axis' + a, axisA[a], to, dur, delay, (v) => { axisA[a] = v; });

  // Pressing a face turns the cube square on to it; pressing it again also
  // brings the zoom back.
  function setFace(f) {
    const again = f && f === face;
    face = f;
    faceBtns.forEach((b) => b.classList.toggle('is-on', b.dataset.face === f));
    document.body.classList.toggle('tt-free', rank >= 3 && !face);
    if (f) camTo(again ? { ...FACES[f], zoom: CUBE_VIEW.zoom } : FACES[f], 700);
  }

  // The wheel, or two fingers, zoom the cube. While the camera is on its
  // way somewhere the zoom waits.
  function zoomBy(factor) {
    if (rank < 3 || running('cam')) return;
    cam.zoom = clamp(cam.zoom * factor, ZOOM_MIN, ZOOM_MAX);
    layoutView();
    kick();
  }

  canvas.addEventListener('wheel', (e) => {
    if (rank < 3) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    zoomBy(Math.exp(-dy * WHEEL));
  }, { passive: false });

  /* ── Ranks ── */

  const RANK_NOTE = [
    'Rank 0. Every idea in one point. Click the point to open it.',
    'Rank 1. Name both ends of the parameter in the panel, then drag ideas from the tray onto the line.',
    'Rank 2. A second parameter crosses the first. Dropping an idea on the plane sets both values.',
    'Rank 3. The plane turns into a cube. Drag the empty space to turn it, scroll to zoom, or pick a face.',
    'Rank 4. Time. The cube turns under a far sun. Back takes ideas away in the order they came, forward brings them in again.',
  ];

  const VIEW_NOTE = [
    RANK_NOTE[0],
    'Rank 1. The ideas along one line, from one end of the first parameter to the other.',
    'Rank 2. A second parameter crosses the first.',
    RANK_NOTE[3],
    RANK_NOTE[4],
  ];

  // Ranks past the named parameters are there to be built, so only the owner
  // gets them. Time needs the whole cube, so it comes with the third.
  const topRank = () => (state.params.length >= MAX_RANK ? TIME_RANK : editable ? MAX_RANK : state.params.length);

  function setRank(r) {
    r = clamp(r, 0, topRank());
    if (r === rank) return;
    const prev = rank, was = dims();
    rank = r;
    const now = dims();        // the axes drawn: the same three at ranks 3 and 4
    ensureParams(r);
    setFocus(null, true);
    setHover(null);            // whatever the pointer rested on is about to move
    if (r === 0) open = false;

    // stage the move so the eye can follow: one axis at a time, and the cube
    // is a turn of the plane, not a flight of points
    let dur = 600, delay = 0, win = [[0, 1], [0, 1], [0, 1]];
    if (was === 0 && now === 1) { dur = 800; win = [[0, 0.65], [0.45, 1], [0.45, 1]]; }
    else if (was === 2 && now === 3) { delay = 1000; }
    else if (Math.abs(now - was) > 1) { dur = 800; }

    reserveTo(r === 0 ? HUD_H : TRAY_H, dur);
    for (let a = 0; a < 3; a++) axisTo(a, a < now ? 1 : 0, 350, a < now && a >= was ? delay : 0);

    if (now === 3 && was !== 3) {
      camTo(CUBE_VIEW, 1000);
      perspTo(PERSP, 600, delay + dur);
      ballTo(1, dur, delay);       // the dots fill out as the plane does
      setFace(null);
    } else if (was === 3 && now !== 3) {
      perspTo(0, 300);
      ballTo(0, dur);
      camTo({ yaw: 0, pitch: 0, zoom: 1 }, 1000, now === 2 ? dur : 0);
      setFace(null);
    }
    if (r === TIME_RANK) enterTime(was === 3 ? 0 : Math.max(1000, delay + dur));
    else if (prev === TIME_RANK) leaveTime();

    relayout({ dur, delay, win });

    dialTo(r);
    facesBox.hidden = r !== 3;
    canvas.setAttribute('aria-label', `Rank ${r}: ideas drawn as nodes${r ? ` along ${now} ${now === 1 ? 'parameter' : 'parameters'}` : ' in one point'}${r === TIME_RANK ? ' and time' : ''}. The same ideas are listed in the panel.`);
    renderParams();
    render();
    // the panel stays as it was, unless a parameter with no names needs it
    if (!booting && !panelOpen && editable && shownParams().some((p) => !p.left && !p.right)) setPanel(true);
    if (r > prev && !coarse.matches && !booting) {
      const blank = paramRows.querySelector('.tt-param:not(.is-hidden) .tt-pole[data-side="left"]:placeholder-shown');
      if (blank) blank.focus({ preventScroll: true });
    }
    if (!booting) announce(editable ? RANK_NOTE[r] : VIEW_NOTE[r]);
  }

  // The panel's buttons and the dial's rows: which ranks there are, and which is on.
  function syncRankBtns() {
    const top = topRank();
    for (const b of rankBtns) {
      const k = +b.dataset.rank;
      b.setAttribute('aria-checked', String(k === rank));
      b.disabled = k > top;
    }
    dialRows.forEach((row, k) => {
      row.hidden = k > top;
      row.setAttribute('aria-selected', String(k === rank));
    });
    dial.setAttribute('aria-activedescendant', dialRows[rank].id);
  }

  /* ── Time: rank 4 ──
     A fourth axis can't be drawn, so it is shown as motion. The cube turns
     slowly by itself and a far sun drifts behind it. Back and forward speed
     both up, against or along their way, until one idea fewer or one more is
     there; how much time that was is never said. A thing with four dimensions
     passing through three is seen as its slice: an idea comes in as a point and
     grows, as a ball does passing through a sheet of paper, and shrinks to a
     point on the way out. It stays its full size in between, like a rod with a
     rounded tip.

     Which ideas are there, and how big, follows from clock.at alone.

     clock.mode says what time is doing, and only the functions below change it:
       off     another rank is on
       still   on a whole number of ideas, with the slow idle turn
       step    on its way to clock.goal, one idea away or, held, several
       jump    going straight to the moment of an idea picked in the list
     The opening sweep (clock.dawn) runs beside it and is over in a few seconds. */

  const clock = {
    mode: 'off',
    at: 0,           // how many ideas have come; between two whole numbers one is on its way
    goal: 0,         // the whole number it is heading for, the same as at while still
    v: 0,            // ideas a second in a step, negative going back
    press: null,     // { dir, since, next } while a time button is down
    drift: 0,        // how much of the idle turn is on
    sun: SUN_START,  // the sun's place across the screen: 0 the left side, 1 the right
    dawn: null,      // { t, way, spin } during the opening sweep: seconds in, how far the sun goes, how much the cube still turns with it
    last: 0,         // the time of the last tick, 0 when it was stopped
  };
  let arrivals = [];      // the ideas in the cube, oldest first
  let passer = null;      // { id, until, alpha, side }: the idea arriving or leaving, named for a moment
  const CALM = 1, BUSY = 2;                 // what a tick asks of the frame loop: only the idle turn, or everything

  const TOP_V = 2 / STEP_S;                 // ideas a second half way through a step, at its fastest
  const PULL = TOP_V * TOP_V;               // and how hard it speeds up to get there

  // The slice of a rounded tip, g of the way through it.
  const slice = (g) => Math.sqrt(1 - (1 - clamp(g, 0, 1)) ** 2);

  // Oldest first. Ideas with no date are older than any with one; among
  // equals the list goes by its own order, where new ideas start at the top.
  function timeline() {
    const at = new Map(state.items.map((it, i) => [it.id, i]));
    const day = (it) => { const t = Date.parse(it.added); return isNaN(t) ? -Infinity : t; };
    return state.items.filter((it) => passes(it) && isPlaced(it))
      .sort((a, b) => (day(a) === day(b) ? at.get(b.id) - at.get(a.id) : day(a) - day(b)))
      .map((it) => it.id);
  }

  // The list or the filter changed. The present stays the present, and a
  // moment in the past keeps the ideas it had.
  function syncArrivals() {
    if (clock.mode === 'off') return;
    const present = clock.goal >= arrivals.length;
    const had = new Set(arrivals.slice(0, clock.goal));
    arrivals = timeline();
    cancel('time');
    clock.mode = 'still';
    clock.goal = clock.at = present ? arrivals.length : arrivals.filter((id) => had.has(id)).length;
    clock.v = 0;
    if (!present) arrivals = [...arrivals.filter((id) => had.has(id)), ...arrivals.filter((id) => !had.has(id))];
    sizeArrivals();
  }

  function sizeArrivals() {
    arrivals.forEach((id, i) => {
      const n = nodes.get(id);
      if (n) n.grow = slice((clock.at - i - GROW_FROM) / (1 - GROW_FROM));
    });
    const said = `${Math.round(clock.at)} of ${arrivals.length}`;
    if (timeCount.textContent !== said) timeCount.textContent = said;
    for (const b of timeBtns) {
      const end = String(clock.goal === (+b.dataset.dir > 0 ? arrivals.length : 0));
      if (b.getAttribute('aria-disabled') !== end) b.setAttribute('aria-disabled', end);
    }
  }

  function enterTime(delay) {
    cancel('grow');
    for (const n of nodes.values()) n.grow = 1;
    arrivals = [];
    passer = null;
    // it opens on the present
    Object.assign(clock, { mode: 'still', at: 0, goal: 0, v: 0, press: null, drift: 0, dawn: null, last: 0 });
    setFace(null);
    sunTo(1, 700, delay);
    if (reduced.matches) { clock.sun = SUN_START; return; }
    // the sun comes up from past the left side and sweeps to its place, about
    // four fifths of its round; still up from a moment ago, it goes right round
    const round = 1 + 2 * sunOff();
    if (sunMix < 0.01) clock.sun = -sunOff();
    let way = SUN_START - clock.sun;
    while (way < round / 2) way += round;
    clock.dawn = { t: -delay / 1000, way, spin: 1 };
  }

  function leaveTime() {
    cancel('time');
    clock.mode = 'off';
    clock.press = clock.dawn = null;
    arrivals = [];
    passer = null;
    sunTo(0, 600);
    // whatever was still to come grows in on the way out
    const from = new Map([...nodes.values()].filter((n) => n.grow < 1).map((n) => [n, n.grow]));
    if (from.size) tween({ tag: 'grow', dur: 500, step: (t) => { for (const [n, g] of from) n.grow = g + (1 - g) * t; } });
  }

  // One idea back or forward. Pressed against the way it is going, it turns round.
  function stepTime(dir) {
    if (clock.mode === 'off') return;
    const way = Math.sign(clock.goal - clock.at);
    const to = way && way !== dir ? (dir > 0 ? Math.ceil(clock.at) : Math.floor(clock.at)) : clock.goal + dir;
    const goal = clamp(to, 0, arrivals.length);
    if (goal === clock.goal) return;
    cancel('time');
    setHover(null);
    setFocus(null, true);
    clock.goal = goal;
    if (reduced.matches) {
      // no sweep: the idea is there, or it isn't
      namePasser(arrivals[Math.min(goal, Math.round(clock.at))], performance.now());
      arrived();
    } else clock.mode = 'step';
    sizeArrivals();
    kick();
  }

  // Straight to the moment an idea is there, for one picked in the list.
  function timeOf(id) {
    const i = arrivals.indexOf(id);
    if (i < 0 || clock.goal > i) return;
    const from = clock.at;
    Object.assign(clock, { mode: 'jump', goal: i + 1, v: 0 });
    tween({
      tag: 'time', dur: 700,
      step: (t) => { clock.at = from + (clock.goal - from) * t; sizeArrivals(); },
      done: arrived,
    });
  }

  function namePasser(id, now) {
    if (!id) return;
    if (!passer || passer.id !== id) passer = { id, alpha: passer ? passer.alpha * 0.5 : 0, until: 0 };
    passer.until = now + NAME_MS;
  }

  function arrived() {
    clock.at = clock.goal;
    clock.v = 0;
    clock.mode = 'still';
    sizeArrivals();
    announce(`${clock.goal} of ${arrivals.length} ideas`);
  }

  // How fast it may still go this far from where it stops.
  const stopV = (d) => TOP_V * (d <= 0.5 ? Math.sqrt(2 * d) : 1 + 4 * (d - 0.5));

  // A button kept down goes on to the next idea before it has stopped at this
  // one. A tap never does, however near the next stop is.
  function holdOn(now) {
    const p = clock.press;
    if (!p || clock.mode === 'jump' || now - p.since < HOLD_MS) return;
    if (reduced.matches) {
      if (now >= p.next) { p.next = now + HOLD_STEP_MS; stepTime(p.dir); }
      return;
    }
    if (Math.abs(clock.goal - clock.at) > (Math.abs(clock.v) > TOP_V * 1.2 ? 1 : 0.5)) return;
    const goal = clamp(clock.goal + p.dir, 0, arrivals.length);
    if (goal !== clock.goal) { clock.goal = goal; clock.mode = 'step'; }
  }

  // Moves clock.at toward its goal: an even pull up to speed, and the same
  // coming down. Held, it goes faster after a while.
  function runStep(dt, now) {
    const gap = clock.goal - clock.at, way = Math.sign(gap), far = Math.abs(gap), stop = stopV(far);
    const p = clock.press;
    const cruise = TOP_V * (p ? 1 + 2 * clamp((now - p.since - HOLD_FAST) / 2500, 0, 1) : clamp(far, 1, 3));
    const want = Math.min(stop, cruise);
    let v = clock.v * way;                      // speed toward the goal, negative while still turning round
    if (v < 0) v = Math.min(0, v + 4 * PULL * dt);
    else if (v < want) v = Math.min(want, v + PULL * dt);
    else v = Math.min(stop, Math.max(want, v - 4 * PULL * dt));
    if (v >= 0 && (v * dt >= far || far < 0.0015)) { arrived(); return; }
    clock.at = clamp(clock.at + way * v * dt, 0, arrivals.length);
    clock.v = way * v;
    // the one on its way in or out
    const i = Math.floor(clock.at);
    if (clock.at - i > GROW_FROM) namePasser(arrivals[i], now);
    sizeArrivals();
  }

  // How much of the opening sweep is done, u of the way through its time:
  // quick to its fastest, then a long slowing down.
  const dawnDone = (u) => { u = clamp(u, 0, 1); return u * u * (10 - u * (20 - u * (15 - 4 * u))); };

  // The sun always gets to its place. The cube turns with it until it is
  // touched. Returns how far the cube turns in this frame.
  function runDawn(dt) {
    const d = clock.dawn;
    if (!d) return 0;
    const was = dawnDone(d.t / DAWN_S);
    d.t += dt;
    const part = dawnDone(d.t / DAWN_S) - was;
    if (clock.mode !== 'still' || focusId || drag) d.spin *= Math.exp(-dt / 0.15);
    clock.sun += part * d.way;
    if (d.t >= DAWN_S) clock.dawn = null;
    return part * DAWN_TURN * d.spin;
  }

  // One frame of rank 4: 0 when nothing is moving, CALM for the idle turn alone, BUSY for the rest.
  function tickTime(now) {
    if (clock.mode === 'off') return 0;
    const dt = clock.last ? Math.min(0.05, (now - clock.last) / 1000) : 0;
    clock.last = now;
    holdOn(now);
    if (clock.mode === 'step') runStep(dt, now);

    // the idle turn waits while a node is pointed at, a card is open or the cube is in hand
    const rest = reduced.matches || !!hoverId || !!focusId || !!drag || running('cam');
    clock.drift += ((rest ? 0 : 1) - clock.drift) * (1 - Math.exp(-dt / 0.25));
    if (rest && clock.drift < 0.01) clock.drift = 0;

    const sweep = clock.v * STEP_TURN * dt;
    const idle = IDLE_TURN * clock.drift * Math.max(0, 1 - Math.abs(clock.v) / TOP_V) * dt;
    const dawn = runDawn(dt);
    // the near side goes left, the far side right, and the sun with it; in hand, the cube goes where the hand does
    if (!drag && !running('cam')) cam.yaw -= clamp(sweep, -TURN_MAX * dt, TURN_MAX * dt) + idle + dawn;
    // held down, the cube stops short of a blur; the sun still goes its whole way for each idea
    clock.sun += (sweep + idle) / (Math.PI * 2) * SUN_PER_TURN;
    const off = sunOff();                               // out of sight on one side, it comes back on the other
    if (clock.sun > 1 + off) clock.sun -= 1 + 2 * off;
    else if (clock.sun < -off) clock.sun += 1 + 2 * off;

    if (passer) {
      const on = now < passer.until;
      passer.alpha = clamp(passer.alpha + (on ? 5 : -2) * dt, 0, 1);
      if (!on && !passer.alpha) passer = null;
    }
    if (clock.mode !== 'still' || clock.press || clock.dawn || passer) return BUSY;
    if (!rest || clock.drift) return CALM;
    clock.last = 0;
    return 0;
  }

  const sunR = () => clamp(Math.min(view.w, view.h) * SUN_SIZE, SUN_MIN, SUN_MAX);
  const sunOff = () => 5 * sunR() / view.w;    // how far past the side it goes before it turns up on the other
  const sunOut = () => clamp(Math.max(-clock.sun, clock.sun - 1) / sunOff(), 0, 1);   // 0 in view, 1 at its furthest out

  // It crosses above the cube, highest in the middle and lower at the two
  // sides, where it also passes under the rank dial.
  function sunAt() {
    const half = 0.42 * Math.min(view.w - EDGE, view.avail) * CUBE_VIEW.zoom;   // the cube's half-height, whatever the zoom
    const high = 0.55 * (view.cy - 1.25 * half);
    const drop = Math.min(0.16 * view.h, 0.12 * view.w);
    return { x: clock.sun * view.w, y: high + drop * (1 - Math.sin(Math.PI * clamp(clock.sun, 0, 1))) };
  }

  // Small, because it is far, but bigger than any node, and mostly glow.
  function drawSun() {
    if (sunMix < 0.01) return;
    const { x, y } = sunAt(), r = sunR(), reach = r * SUN_GLOW;
    const g = ctx.createRadialGradient(x, y, 0, x, y, reach);
    // brightness by distance, in radii of the disc
    for (const [at, a] of [[0, 1], [0.92, 1], [1.08, 0.5], [1.5, 0.3], [2.4, 0.17], [3.8, 0.088], [5.8, 0.042], [8.5, 0.017], [11.5, 0.005], [14, 0]]) {
      g.addColorStop(at / SUN_GLOW, `rgba(255, 255, 255, ${a})`);
    }
    ctx.globalAlpha = sunMix * (1 - sunOut());   // the last of its glow goes before it changes sides
    ctx.fillStyle = g;
    dot(x, y, reach, false);
    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 1;
  }

  for (const b of timeBtns) {
    const dir = +b.dataset.dir;
    b.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      b.setPointerCapture(e.pointerId);
      const since = performance.now();
      clock.press = { dir, since, next: since + HOLD_MS };
      stepTime(dir);
    });
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(end, () => { clock.press = null; });
    b.addEventListener('click', (e) => { if (e.detail === 0) stepTime(dir); });   // from the keyboard, or a screen reader
    b.addEventListener('contextmenu', (e) => e.preventDefault());                 // a long press is a hold
  }

  timeBox.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    // a key held down keeps one step ahead, no more
    const full = e.repeat && Math.abs(clock.goal - clock.at) > 1;
    if (dir) {
      e.preventDefault();
      e.stopPropagation();    // elsewhere the arrows change the rank
      if (!full) stepTime(dir);
    } else if (full && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
  });

  /* ── The rank dial ──
     The ranks sit round a wheel seen from the front, like one ring of a
     suitcase lock: drag it, scroll it, press a rank, or use the up and down
     keys. It stops at the first and last rank; it never wraps round. A drag
     turns the dial alone, and the scene follows once it is let go, so rolling
     past a rank doesn't start its move. */

  let dialPos = 0;           // the rank in front; between two while the dial turns
  let dialR = 0;             // px: the wheel's radius
  let dialDrag = null;
  let dialRect = { x: 0, y: 0, w: 0, h: 0 };   // the corner it takes, which labels keep clear of

  function measureDial() {
    dialR = (dial.clientHeight / 2 - 6) / Math.sin(2 * DIAL_TURN);   // two ranks away still fits the box
    dialRect = { x: 0, y: 0, w: dial.offsetLeft + dial.offsetWidth, h: dial.offsetTop + dial.offsetHeight };
    drawDial();
  }

  function drawDial() {
    dialRows.forEach((row, k) => {
      const off = k - dialPos, far = Math.min(Math.abs(off), DIAL_LIT.length - 1);
      const i = Math.floor(far), next = DIAL_LIT[Math.min(i + 1, DIAL_LIT.length - 1)];
      const angle = clamp(off * DIAL_TURN, -Math.PI / 2, Math.PI / 2);
      row.style.transform = `translateY(${(dialR * Math.sin(angle)).toFixed(2)}px) scaleY(${Math.cos(angle).toFixed(3)})`;
      row.style.setProperty('--lit', (DIAL_LIT[i] + (next - DIAL_LIT[i]) * (far - i)).toFixed(3));
      row.style.pointerEvents = far > 2.5 ? 'none' : '';   // turned out of sight
    });
  }

  function dialTo(r) {
    const from = dialPos;
    if (from === r) { cancel('dial'); return; }
    tween({
      tag: 'dial', dur: 280 + 90 * Math.abs(r - from),
      step: (t) => { dialPos = from + (r - from) * t; drawDial(); },
    });
  }

  dial.addEventListener('pointerdown', (e) => {
    if (dialDrag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const row = e.target.closest('.tt-dial-row');
    dial.setPointerCapture(e.pointerId);
    dialDrag = { pid: e.pointerId, row, y0: e.clientY, pos0: dialPos, pos: dialPos, v: 0, t: e.timeStamp, moved: false };
  });

  dial.addEventListener('pointermove', (e) => {
    const d = dialDrag;
    if (!d || e.pointerId !== d.pid) return;
    if (!d.moved) {
      if (Math.abs(e.clientY - d.y0) < DRAG_PX) return;
      d.moved = true;
      d.y0 = e.clientY;      // start from here, so the dial doesn't jump the few px it waited
      d.pos0 = d.pos = dialPos;
      cancel('dial');
      dial.classList.add('is-turning');
    }
    // pulling up brings the next rank round, one row's height for each
    const pos = d.pos0 + (d.y0 - e.clientY) / (dialR * Math.sin(DIAL_TURN));
    const dt = Math.max(1, e.timeStamp - d.t);
    d.v = 0.6 * (pos - d.pos) / dt + 0.4 * d.v;
    d.t = e.timeStamp;
    d.pos = pos;
    const top = topRank(), stop = clamp(pos, 0, top);
    dialPos = stop + DIAL_GIVE * Math.tanh(pos - stop);   // past an end it only gives a little
    drawDial();
  });

  function endDial(e) {
    const d = dialDrag;
    if (!d || e.pointerId !== d.pid) return;
    dialDrag = null;
    dial.classList.remove('is-turning');
    if (!d.moved) {
      if (e.type === 'pointerup' && d.row) pressDial(+d.row.dataset.rank);
      return;
    }
    let to = rank;
    if (e.type === 'pointerup') {
      const roll = e.timeStamp - d.t < 60 ? d.v * DIAL_FLICK : 0;   // held still before letting go: no roll
      to = clamp(Math.round(d.pos + roll), 0, topRank());
    }
    if (to === rank) dialTo(rank);
    else setRank(to);
  }

  dial.addEventListener('pointerup', endDial);
  dial.addEventListener('pointercancel', endDial);

  // A faded rank comes to the front; the one already there gives way to the next.
  function pressDial(k) {
    setRank(k === rank ? rank + 1 : k);
  }

  // A press that came from a screen reader, with no pointer behind it.
  dial.addEventListener('click', (e) => {
    const row = e.target.closest('.tt-dial-row');
    if (row && e.detail === 0) setRank(+row.dataset.rank);
  });

  // One scroll turns it one rank, and on again only if it keeps going, so a
  // trackpad's glide doesn't run through all of them.
  let wheelSum = 0, wheelAt = -Infinity, wheelNeed = WHEEL_FIRST;
  dial.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return;   // the browser's own zoom
    e.preventDefault();
    if (dialDrag) return;
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    if (e.timeStamp - wheelAt > WHEEL_REST || dy * wheelSum < 0) { wheelSum = 0; wheelNeed = WHEEL_FIRST; }
    wheelAt = e.timeStamp;
    wheelSum += dy;
    if (Math.abs(wheelSum) < wheelNeed) return;
    const dir = Math.sign(wheelSum);
    wheelSum = dir * 1e-6;   // spent, but the way it was going is kept
    wheelNeed = WHEEL_NEXT;
    setRank(rank + dir);
  }, { passive: false });

  dial.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || dialDrag) return;
    const to = { ArrowDown: rank + 1, ArrowUp: rank - 1, Home: 0, End: topRank() }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setRank(to);
  });

  function bloom() {
    open = true;
    relayout({ dur: 700 });
    announce(`${state.items.length} ideas. Click one to open it, or the empty space to close the point.`);
  }

  function collapse() {
    setFocus(null, true);
    open = false;
    relayout({ dur: 500 });
  }

  /* ── Focus and the card ── */

  function setFocus(id, quiet) {
    if (id === focusId) return;
    focusId = id;
    if (planId && planId !== id) {
      // leaving an open plan for another idea or empty space: send what was typed now
      if (lastSaved !== confirmed) push();
      planId = null;
      planEdit = false;
    }
    for (const el of document.querySelectorAll('.tt-item.is-focus, .tt-tray-node.is-focus')) el.classList.remove('is-focus');
    if (id) {
      for (const el of document.querySelectorAll(`.tt-list [data-id="${CSS.escape(id)}"], .tt-tray-node[data-id="${CSS.escape(id)}"]`)) el.classList.add('is-focus');
      const row = list.querySelector(`[data-id="${CSS.escape(id)}"]`);
      if (row && panelOpen) row.scrollIntoView({ block: 'nearest', behavior: reduced.matches ? 'auto' : 'smooth' });
    }
    renderCard();
    if (!quiet && id) {
      const item = byId(id);
      if (item) announce(item.text);
    }
    kick();
  }

  function renderCard() {
    const item = focusId && byId(focusId);
    cardKey = null;
    if (!item) {
      planId = null;
      planEdit = false;
      card.hidden = true;
      card.classList.remove('is-plan');
      card.textContent = '';
      return;
    }
    if (planId !== item.id) { planId = null; planEdit = false; }
    if (planEdit && !canWritePlan()) planEdit = false;   // signed out while writing
    // a redraw while the plan is being written puts the cursor back where it was
    const old = card.querySelector('.tt-plan-field');
    const caret = old && document.activeElement === old
      ? { a: old.selectionStart, b: old.selectionEnd, top: old.scrollTop } : null;
    card.textContent = '';
    card.classList.toggle('is-plan', !!planId);
    card.append(row(item, true));
    if (planId) card.append(planPane(item));
    else if (canPlan(item)) card.append(planFoot(item));
    card.hidden = false;
    positionCard();
    const f = caret && card.querySelector('.tt-plan-field');
    if (f) {
      f.focus({ preventScroll: true });
      f.setSelectionRange(caret.a, caret.b);
      f.scrollTop = caret.top;
    }
  }

  let cardKey = null;   // where the card was last put, so a still picture costs no layout

  function positionCard() {
    const n = nodes.get(focusId);
    if (!n) return;
    if (planId) {
      // opened out to its plan, the card sits in the middle of the scene and stays put
      const key = `plan:${view.w}x${view.h}`;
      if (key === cardKey) return;
      cardKey = key;
      card.style.setProperty('--x', `${Math.round(Math.max(12, (view.w - card.offsetWidth) / 2))}px`);
      card.style.setProperty('--y', `${Math.round(Math.max(12, (view.h - card.offsetHeight) / 2))}px`);
      return;
    }
    const key = n.tray ? 'tray' : `${n.sx},${n.sy}`;
    if (key === cardKey) return;
    cardKey = key;
    let ax, ay;
    if (n.tray) {
      const el = tray.hidden ? timeBox : trayNodes.querySelector(`[data-id="${CSS.escape(n.id)}"]`);
      if (!el) return;
      const r = el.getBoundingClientRect(), s = scene.getBoundingClientRect();
      ax = r.left + r.width / 2 - s.left;
      ay = r.top - s.top - 10 - card.offsetHeight;
    } else {
      ax = n.sx;
      ay = n.sy;
    }
    const cw = card.offsetWidth, ch = card.offsetHeight;
    const off = Math.max(16, n.r + 10);      // clear of the ring round the node
    let x = n.tray ? ax - cw / 2 : ax + off;
    let y = n.tray ? ay : ay - 18;
    if (!n.tray && x + cw > view.w - 12) x = ax - off - cw;
    x = clamp(x, 12, Math.max(12, view.w - cw - 12));
    y = clamp(y, 12, Math.max(12, view.h - ch - 12));
    card.style.setProperty('--x', `${Math.round(x)}px`);
    card.style.setProperty('--y', `${Math.round(y)}px`);
  }

  /* ── The plan: a long note on an idea, written in the card opened out ──
     Plain text, kept as typed. A line that starts with "• " (or "- ", "* ")
     reads as a bullet point, two or more spaces before it make it a sub-point,
     and a blank line starts a new paragraph. */

  // Visitors get the Plan button only where there is a plan to read. The
  // owner gets it on every idea, unless the server is too old to keep plans.
  const canWritePlan = () => editable && plansOk;
  const canPlan = (item) => !!item.plan || canWritePlan();
  const lineStart = (v, i) => (i <= 0 ? 0 : v.lastIndexOf('\n', i - 1) + 1);

  function planButton(cls, label, title, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    if (title) b.title = title;
    b.addEventListener('click', fn);
    return b;
  }

  // The card's foot while it is small: the way into the plan.
  function planFoot(item) {
    const foot = document.createElement('div');
    foot.className = 'tt-card-foot';
    const b = planButton('tt-plan-btn' + (item.plan ? ' has-plan' : ''), 'Plan',
      item.plan ? 'Open the plan' : 'Write a plan', () => openPlan(item.id));
    b.setAttribute('aria-expanded', 'false');
    if (planFlash && planFlash.id === item.id) foot.append(planSaveNote());
    foot.append(b);
    return foot;
  }

  // "Saving…", then "Saved 10:17 AM", or why not: the plan's own word on
  // the save, which the status line under the list says at more length.
  function planSaveText() {
    if (lastSaved === confirmed) {
      const d = savedAt ? new Date(savedAt) : null;
      return d && !isNaN(d) ? `Saved ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : 'Saved';
    }
    return saveTrouble ? 'Not saved yet · kept in this browser' : 'Saving…';
  }

  function planSaveNote() {
    const n = document.createElement('span');
    n.className = 'tt-plan-save';
    n.setAttribute('role', 'status');
    n.textContent = planSaveText();
    n.classList.toggle('is-trouble', lastSaved !== confirmed && saveTrouble);
    return n;
  }

  function showPlanSave() {
    for (const n of card.querySelectorAll('.tt-plan-save')) {
      n.textContent = planSaveText();
      n.classList.toggle('is-trouble', lastSaved !== confirmed && saveTrouble);
    }
  }

  // After closing a plan that changed, the note stays on the small card until
  // the save has landed and a moment more; trouble keeps it there.
  function flashPlanSave(id) {
    if (planFlash) clearTimeout(planFlash.timer);
    planFlash = { id, timer: 0 };
    const fade = () => {
      if (!planFlash || planFlash.id !== id) return;
      if (lastSaved !== confirmed) { planFlash.timer = setTimeout(fade, 1000); return; }
      const n = card.querySelector('.tt-plan-save');
      if (n) n.classList.add('is-gone');
      planFlash.timer = setTimeout(() => {
        if (!planFlash || planFlash.id !== id) return;
        planFlash = null;
        const m = card.querySelector('.tt-card-foot .tt-plan-save');
        if (m) m.remove();
      }, 400);
    };
    planFlash.timer = setTimeout(fade, 2500);
  }

  function planPane(item) {
    const writable = canWritePlan();
    const pane = document.createElement('div');
    pane.className = 'tt-plan';

    const bar = document.createElement('div');
    bar.className = 'tt-plan-bar';
    const title = document.createElement('span');
    title.className = 'tt-plan-title';
    title.textContent = 'Plan';
    const tools = document.createElement('div');
    tools.className = 'tt-plan-tools';
    if (planEdit) {
      const bullets = planButton('tt-plan-tool tt-plan-bullets', '• List',
        'Bullet points on these lines, or off again (Shift+Cmd+8)', toggleBullets);
      bullets.addEventListener('pointerdown', (e) => e.preventDefault());   // the cursor stays in the text
      tools.append(bullets);
    } else if (writable) {
      tools.append(planButton('tt-plan-tool tt-plan-edit', 'Edit', 'Write in the plan', () => setPlanEdit(true)));
    }
    const close = planButton('tt-plan-tool tt-plan-close', 'Close',
      writable ? 'Save and go back to the small card (Esc)' : 'Back to the small card (Esc)', () => closePlan(true));
    close.setAttribute('aria-expanded', 'true');
    tools.append(close);
    const head = document.createElement('div');
    head.className = 'tt-plan-head';
    head.append(title);
    if (writable) head.append(planSaveNote());
    bar.append(head, tools);
    pane.append(bar);

    if (planEdit) {
      const f = document.createElement('textarea');
      f.className = 'tt-plan-field';
      f.maxLength = MAX_PLAN;
      f.value = item.plan || '';
      f.placeholder = 'Lay out the plan.\n\nStart a line with - for a bullet point.';
      f.setAttribute('aria-label', `Plan for “${item.text}”`);
      f.addEventListener('input', onPlanInput);
      f.addEventListener('keydown', onPlanKey);
      pane.append(f);
    } else {
      const v = document.createElement('div');
      v.className = 'tt-plan-view';
      if (item.plan) v.append(...planBlocks(item.plan));
      else {
        const p = document.createElement('p');
        p.className = 'tt-plan-empty';
        p.textContent = 'No plan yet.';
        v.append(p);
      }
      if (writable) {
        // a click on the words starts writing, unless it was to select some
        v.classList.add('is-writable');
        v.addEventListener('click', () => {
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed) return;
          setPlanEdit(true);
        });
      }
      pane.append(v);
    }

    if (editable && !plansOk) {
      const note = document.createElement('p');
      note.className = 'tt-plan-note';
      note.textContent = 'Plans can’t be written yet: the server needs updating first, or it would drop them.';
      pane.append(note);
    }
    return pane;
  }

  // The plan as the page shows it: bullet lines gathered into lists, other
  // lines into paragraphs. Text only, never markup.
  function planBlocks(text) {
    const out = [];
    let ul = null, p = null;
    for (const line of text.split('\n')) {
      const m = line.match(BULLET_RE);
      if (m) {
        p = null;
        const rest = line.slice(m[0].length);
        if (!rest.trim()) continue;
        if (!ul) { ul = document.createElement('ul'); out.push(ul); }
        const li = document.createElement('li');
        li.textContent = rest;
        if (m[1].replace(/\t/g, '  ').length >= 2) li.className = 'is-sub';
        ul.append(li);
      } else if (!line.trim()) {
        ul = p = null;
      } else {
        ul = null;
        if (p) p.append(document.createElement('br'), line);
        else { p = document.createElement('p'); p.textContent = line; out.push(p); }
      }
    }
    return out;
  }

  function openPlan(id) {
    const item = byId(id);
    if (!item) return;
    if (finishEdit) finishEdit();
    planId = id;
    planBefore = item.plan || '';
    if (planFlash) { clearTimeout(planFlash.timer); planFlash = null; }
    planEdit = canWritePlan() && !item.plan;   // nothing written yet: straight to the blank page
    renderCard();
    const f = card.querySelector(planEdit ? '.tt-plan-field' : '.tt-plan-view.is-writable, .tt-plan-close');
    if (f) f.focus({ preventScroll: true });
    announce(planEdit ? 'Plan opened. Type it out.' : 'Plan opened.');
  }

  // Closing saves: what was typed is already on its way (save() runs as you
  // type), so a change still waiting out the pause is sent now, and the small
  // card says when the server has it.
  function closePlan(refocus) {
    if (!planId) return;
    const item = byId(planId);
    const changed = !!item && canWritePlan() && (item.plan || '') !== planBefore;
    planId = null;
    planEdit = false;
    planBefore = null;
    if (changed) {
      if (lastSaved !== confirmed) push();
      flashPlanSave(item.id);
      announce('Plan closed. Saving.');
    }
    renderCard();
    const b = card.querySelector('.tt-plan-btn');
    if (refocus && b) b.focus({ preventScroll: true });
  }

  function setPlanEdit(on) {
    planEdit = on && canWritePlan();
    renderCard();
    if (planEdit) {
      const f = card.querySelector('.tt-plan-field');
      if (f) { f.focus({ preventScroll: true }); f.setSelectionRange(f.value.length, f.value.length); }
    } else {
      const b = card.querySelector('.tt-plan-edit, .tt-plan-close');
      if (b) b.focus({ preventScroll: true });
    }
  }

  // Every keystroke is kept; save() runs a burst of them together, and Cmd+Z
  // outside the field takes back the whole stretch of writing at once.
  function storePlan(v) {
    const item = byId(planId);
    if (!item || !canWritePlan()) return;
    const t = v.slice(0, MAX_PLAN);
    if (t.trim()) item.plan = t;
    else delete item.plan;
    save('plan:' + item.id);
  }

  // Typed in, so the field's own undo (Cmd+Z while writing) can take it back.
  function insert(f, text) {
    f.focus({ preventScroll: true });
    const cmd = text ? ['insertText', text] : ['delete'];
    let ok = false;
    try { ok = document.execCommand(cmd[0], false, cmd[1]); } catch { ok = false; }
    if (!ok) {
      f.setRangeText(text, f.selectionStart, f.selectionEnd, 'end');
      storePlan(f.value);
    }
  }

  function onPlanInput(e) {
    const f = e.target;
    // "- " or "* " typed at the start of a line becomes a bullet point
    if (e.inputType === 'insertText' && e.data === ' ') {
      const i = f.selectionStart;
      if (/^\s*[-*] $/.test(f.value.slice(lineStart(f.value, i), i))) {
        f.setSelectionRange(i - 2, i);
        insert(f, BULLET);
        return;
      }
    }
    storePlan(f.value);
  }

  function onPlanKey(e) {
    const f = e.target;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Escape' || (mod && e.key === 'Enter')) { e.preventDefault(); e.stopPropagation(); closePlan(true); return; }
    if (mod && e.shiftKey && (e.key === '8' || e.key === '*' || e.code === 'Digit8')) { e.preventDefault(); toggleBullets(); return; }
    if (e.key !== 'Enter' || e.shiftKey || e.altKey || mod || e.isComposing) return;
    if (f.selectionStart !== f.selectionEnd) return;
    // Enter on a bullet point starts the next one; on an empty one it ends the list
    const v = f.value, i = f.selectionStart, a = lineStart(v, i);
    const m = v.slice(a, i).match(BULLET_RE);
    if (!m) return;
    e.preventDefault();
    let b = v.indexOf('\n', i);
    if (b < 0) b = v.length;
    if (!v.slice(a + m[0].length, b).trim()) {
      f.setSelectionRange(a, b);
      insert(f, '');
    } else {
      insert(f, '\n' + m[1] + BULLET);
    }
  }

  // The • List button: every line the selection touches becomes a bullet
  // point, or, if they all are already, a plain line again.
  function toggleBullets() {
    const f = card.querySelector('.tt-plan-field');
    if (!f) return;
    const v = f.value;
    const s0 = f.selectionStart;
    let s1 = f.selectionEnd;
    if (s1 > s0 && v[s1 - 1] === '\n') s1 -= 1;   // a selection that ends at a line's start doesn't take that line
    const a = lineStart(v, s0);
    let b = v.indexOf('\n', s1);
    if (b < 0) b = v.length;
    const lines = v.slice(a, b).split('\n');
    const filled = lines.filter((l) => l.trim());
    const allBullets = filled.length > 0 && filled.every((l) => BULLET_RE.test(l));
    const out = lines.map((l) => {
      if (allBullets) return l.replace(BULLET_RE, '$1');
      if (BULLET_RE.test(l) || (!l.trim() && lines.length > 1)) return l;
      return l.replace(/^(\s*)/, `$1${BULLET}`);
    }).join('\n');
    f.setSelectionRange(a, b);
    insert(f, out);
    announce(allBullets ? 'Bullet points off' : 'Bullet points on');
  }

  /* ── Hover: a dot and its row light up together ── */

  function setHover(id) {
    canvas.style.cursor = id ? 'pointer' : (rank >= 3 ? 'grab' : '');
    if (id === hoverId) return;
    hoverId = id;
    for (const el of list.querySelectorAll('.is-hover')) el.classList.remove('is-hover');
    if (id && id !== 'cell') {
      const row = list.querySelector(`[data-id="${CSS.escape(id)}"]`);
      if (row) row.classList.add('is-hover');
    }
    kick();
  }

  list.addEventListener('pointerover', (e) => {
    if (rowDrag) return;
    const row = e.target.closest('.tt-item');
    if (row) setHover(row.dataset.id);
  });
  list.addEventListener('pointerleave', () => { if (!rowDrag) setHover(null); });
  list.addEventListener('focusin', (e) => {
    const row = e.target.closest('.tt-item');
    if (row) setHover(row.dataset.id);
  });
  list.addEventListener('focusout', (e) => {
    if (!list.contains(e.relatedTarget)) setHover(null);
  });

  /* ── Pointer work on the scene ── */

  let drag = null;
  const pointers = new Map();   // pointerId → {x, y} of every finger on the scene, for the pinch
  let lastTap = null;           // the last tap on empty space: two in a row add an idea there

  const scenePoint = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const pinchSpan = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  // The node under a point: the front one it lies on, or else the nearest within reach.
  function hit(x, y) {
    let near = null, best = HIT_NODE;
    for (let i = drawn.length - 1; i >= 0; i--) {
      const n = drawn[i];
      if (!n.shown || n.grow < 0.5) continue;
      const d = Math.hypot(n.sx - x, n.sy - y);
      if (d <= n.r) return n;
      const reach = d - n.r + DOT;           // from its edge, so a ball has the margin a dot has
      if (reach <= best) { best = reach; near = n; }
    }
    return near;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const { x, y } = scenePoint(e);
    pointers.set(e.pointerId, { x, y });
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
    if (pointers.size === 2 && rank >= 3 && (!drag || drag.kind !== 'tray')) {
      // a second finger: whatever the first was doing becomes a pinch
      if (drag && drag.kind === 'node' && drag.moved) relayout({ dur: 200 });
      cancel('cam');
      drag = { kind: 'pinch', d0: pinchSpan(), z0: cam.zoom, moved: true };
      kick();
      return;
    }
    if (drag) return;
    const closed = rank === 0 && !open;
    if (closed) {
      drag = { kind: 'cell', pid: e.pointerId, inside: Math.hypot(x - view.cx, y - view.cy) <= HIT_CELL };
    } else {
      const n = hit(x, y);
      if (n && rank > 0 && canPlace()) drag = { kind: 'node', pid: e.pointerId, id: n.id, x0: x, y0: y, z2: n.sz, moved: false };
      else if (n) drag = { kind: 'pick', pid: e.pointerId, id: n.id };
      else if (rank >= 3) drag = { kind: 'orbit', pid: e.pointerId, x0: x, y0: y, x, y, moved: false };
      else drag = { kind: 'bg', pid: e.pointerId };
    }
    kick();
  });

  canvas.addEventListener('pointermove', (e) => {
    const { x, y } = scenePoint(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x, y });
    if (!drag) {
      if (rank === 0 && !open) setHover(Math.hypot(x - view.cx, y - view.cy) <= HIT_CELL ? 'cell' : null);
      else { const n = hit(x, y); setHover(n ? n.id : null); }
      return;
    }
    if (drag.kind === 'pinch') {
      if (pointers.size === 2) {
        cam.zoom = clamp(drag.z0 * pinchSpan() / drag.d0, ZOOM_MIN, ZOOM_MAX);
        layoutView();
      }
      kick();
      return;
    }
    if (e.pointerId !== drag.pid) return;
    if (drag.kind === 'node') {
      if (!drag.moved && Math.hypot(x - drag.x0, y - drag.y0) < DRAG_PX) return;
      drag.moved = true;
      const n = nodes.get(drag.id);
      const p = unproject(x, y, drag.z2).map((v) => clamp(v, -1, 1));
      if (rank === 1) p[1] = n.pos[1];   // on the line, the swarm offset is not a value
      if (rank <= 2) p[2] = 0;
      n.pos = p;
      canvas.style.cursor = 'grabbing';
    } else if (drag.kind === 'orbit') {
      if (!drag.moved && Math.hypot(x - drag.x0, y - drag.y0) < DRAG_PX) return;
      drag.moved = true;
      cancel('cam');
      cam.yaw += (x - drag.x) * ORBIT;
      cam.pitch = clamp(cam.pitch + (y - drag.y) * ORBIT, -PITCH_MAX, PITCH_MAX);
      drag.x = x; drag.y = y;
      if (face) setFace(null);
      canvas.style.cursor = 'grabbing';
    }
    kick();
  });

  function endScenePointer(e) {
    pointers.delete(e.pointerId);
    if (!drag || drag.kind === 'tray') return;
    if (drag.kind === 'pinch') {
      if (pointers.size < 2) drag = null;
      kick();
      return;
    }
    if (e.pointerId !== drag.pid) return;
    const d = drag;
    drag = null;
    canvas.style.cursor = '';
    if (e.type === 'pointercancel') {
      if (d.kind === 'node' && d.moved) relayout({ dur: 200 });   // back to where its values put it
      kick();
      return;
    }
    const { x, y } = scenePoint(e);
    if (d.kind === 'cell') {
      if (d.inside) bloom();
    } else if (d.kind === 'pick') {
      setFocus(focusId === d.id ? null : d.id);
    } else if (d.kind === 'node') {
      if (d.moved) commitPos(nodes.get(d.id));
      else setFocus(focusId === d.id ? null : d.id);
    } else if (!d.moved) {
      // empty space: one tap closes what is open; two in a row add an idea here
      const now = performance.now();
      if (canPlace() && rank > 0 && lastTap && now - lastTap.t < TAP_MS && Math.hypot(x - lastTap.x, y - lastTap.y) < TAP_PX) {
        lastTap = null;
        addAt(x, y);
      } else {
        lastTap = { t: now, x, y };
        if (focusId) setFocus(null, true);
        else if (rank === 0 && open) collapse();
      }
    }
    kick();
  }

  canvas.addEventListener('pointerup', endScenePointer);
  canvas.addEventListener('pointercancel', endScenePointer);
  canvas.addEventListener('pointerleave', () => { if (!drag) setHover(null); });

  // Where a node was dropped is its value on each shown parameter.
  function commitPos(n) {
    const item = n && byId(n.id);
    if (!item) return;
    shownParams().forEach((p, a) => {
      if (rank === 1 && a > 0) return;
      item.scores[p.id] = round3(clamp(n.pos[a], -1, 1));
    });
    commit({ dur: 350 });
    announce(`Placed “${item.text}”`);
  }

  // Two taps on empty space put a new idea there, with the values that spot
  // means, and open its card to be written.
  function addAt(x, y) {
    if (!editable) return;
    const pos = unproject(x, y, 0).map((v) => clamp(v, -1, 1));
    if (rank <= 2) pos[2] = 0;
    const item = { id: uid(), text: NEW_TEXT, done: false, scores: {}, added: new Date().toISOString() };
    showAddedIdeas();
    shownParams().forEach((p, a) => { if (!(rank === 1 && a > 0)) item.scores[p.id] = round3(pos[a]); });
    state.items.unshift(item);
    commit({ dur: 400 });
    setFocus(item.id, true);
    const btn = card.querySelector('.tt-text');
    if (btn) startEdit(btn.closest('.tt-item'), true);
    announce('A new idea, placed here. Type what it is.');
  }

  /* ── Tray ── */

  let trayKey = '';   // what the tray was last built from

  function renderTray() {
    const waiting = state.items.filter((it) => { const n = nodes.get(it.id); return n && n.tray; });
    tray.hidden = rank === 0 || rank === TIME_RANK || waiting.length === 0;
    timeBox.hidden = rank !== TIME_RANK;
    const low = !tray.hidden || !timeBox.hidden;   // something sits along the bottom
    scene.classList.toggle('has-tray', low);
    document.body.classList.toggle('tt-has-tray', low);
    cardKey = null;
    const key = JSON.stringify([tray.hidden, timeBox.hidden, tray.hidden ? [] : waiting.map((it) => [it.id, it.text, it.done])]);
    if (key === trayKey) return;
    trayKey = key;
    trayLabel.textContent = `unplaced · ${waiting.length}`;
    trayNodes.textContent = '';
    if (!tray.hidden) for (const it of waiting) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tt-tray-node' + (it.done ? ' is-done' : '') + (it.id === focusId ? ' is-focus' : '');
      b.dataset.id = it.id;
      b.title = it.text;
      const d = document.createElement('span');
      d.className = 'tt-dot';
      const t = document.createElement('span');
      t.className = 'tt-tray-text';
      t.textContent = it.text;
      b.append(d, t);
      trayNodes.append(b);
    }
    measureTray();
  }

  trayNodes.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.tt-tray-node');
    if (!el || drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const { x, y } = scenePoint(e);
    drag = { kind: 'tray', id: el.dataset.id, el, x0: x, y0: y, x, y, moved: false };
    el.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  trayNodes.addEventListener('pointermove', (e) => {
    if (!drag || drag.kind !== 'tray') return;
    const { x, y } = scenePoint(e);
    drag.x = x; drag.y = y;
    if (!editable) return;   // a visitor's tap on a pill only opens the idea
    if (!drag.moved) {
      const dx = x - drag.x0, dy = y - drag.y0;
      if (Math.hypot(dx, dy) < DRAG_PX) return;
      // a finger moving sideways is scrolling the tray; the browser takes it from here
      if (e.pointerType !== 'mouse' && Math.abs(dx) > Math.abs(dy)) return;
      drag.moved = true;
      drag.el.classList.add('is-lifted');
      document.body.classList.add('tt-dragging');
    }
    kick();
  });

  function endTrayPointer(e) {
    if (!drag || drag.kind !== 'tray') return;
    const d = drag;
    drag = null;
    document.body.classList.remove('tt-dragging');
    d.el.classList.remove('is-lifted');
    if (e.type === 'pointercancel') { kick(); return; }
    if (!d.moved) { setFocus(focusId === d.id ? null : d.id); return; }
    const t = tray.getBoundingClientRect(), s = scene.getBoundingClientRect();
    const overTray = e.clientX >= t.left && e.clientX <= t.right && e.clientY >= t.top - 8 && e.clientY <= t.bottom;
    const inScene = e.clientX >= s.left && e.clientX <= s.right && e.clientY >= s.top && e.clientY <= s.bottom;
    if (!inScene || overTray) { kick(); return; }
    const n = nodes.get(d.id);
    if (!n) return;
    n.pos = unproject(d.x, d.y, 0).map((v) => clamp(v, -1, 1));
    if (rank <= 2) n.pos[2] = 0;
    n.shown = true;
    n.alpha = 1;
    n.tray = false;
    commitPos(n);
  }

  trayNodes.addEventListener('pointerup', endTrayPointer);
  trayNodes.addEventListener('pointercancel', endTrayPointer);

  // Enter or Space on a pill (a click with no pointer behind it) opens the idea.
  trayNodes.addEventListener('click', (e) => {
    if (e.detail !== 0) return;
    const el = e.target.closest('.tt-tray-node');
    if (el) setFocus(focusId === el.dataset.id ? null : el.dataset.id);
  });

  /* ── Panel: parameters ── */

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function svg(viewBox, size, build) {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', viewBox);
    s.setAttribute('width', size);
    s.setAttribute('height', size);
    s.setAttribute('aria-hidden', 'true');
    build(s);
    return s;
  }

  function shape(s, tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    s.append(el);
  }

  const gripIcon = () => svg('0 0 10 16', 14, (s) => {
    for (const cy of [3, 8, 13]) for (const cx of [3, 7]) shape(s, 'circle', { cx, cy, r: 1.3, fill: 'currentColor' });
  });

  const checkIcon = () => svg('0 0 12 12', 12, (s) => {
    shape(s, 'path', { d: 'M2.5 6.2 5 8.6 9.6 3.6', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  });

  const crossIcon = () => svg('0 0 12 12', 12, (s) => {
    shape(s, 'path', { d: 'M3 3l6 6M9 3 3 9', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round' });
  });

  const pencilIcon = () => svg('0 0 12 12', 12, (s) => {
    shape(s, 'path', { d: 'M8.1 2.2 9.8 3.9 4.3 9.4 2 10l.6-2.3zM7 3.3 8.7 5', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  });

  const swapIcon = () => svg('0 0 14 14', 14, (s) => {
    shape(s, 'path', { d: 'M2 5h10M9 2l3 3-3 3M12 9H2m3-3L2 9l3 3', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  });

  function iconButton(cls, label, icon) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tt-icon ' + cls;
    b.setAttribute('aria-label', label);
    b.append(icon());
    return b;
  }

  // Every parameter has a row, the ones past the rank dimmed: they keep their
  // names and values, and come back when the rank does.
  function renderParams() {
    syncRankBtns();   // how many there are decides which ranks there are
    paramRows.textContent = '';
    paramsBox.hidden = !editable && !state.params.length;
    state.params.forEach((p, i) => {
      const row = document.createElement('div');
      row.className = 'tt-param' + (i >= rank ? ' is-hidden' : '');
      row.dataset.param = p.id;
      if (i >= rank) row.title = `Not drawn at rank ${rank}. Press ${i + 1} to show it.`;
      const n = document.createElement('span');
      n.className = 'tt-param-n';
      n.textContent = String(i + 1);
      const name = p.left || p.right ? `${p.left || '—'} to ${p.right || '—'}` : `parameter ${i + 1}`;
      if (!editable) {
        // a visitor reads the two ends; nothing here takes a click
        if (i >= rank) row.title = `Not drawn at rank ${rank}.`;
        const to = document.createElement('span');
        to.className = 'tt-param-to';
        to.textContent = 'to';
        row.classList.add('is-static');
        row.append(n, poleText(p.left), to, poleText(p.right));
        paramRows.append(row);
        return;
      }
      row.append(
        n,
        pole(p, 'left', i),
        iconButton('tt-swap', `Swap the ends of ${name}`, swapIcon),
        pole(p, 'right', i),
        iconButton('tt-param-remove', `Remove ${name}`, crossIcon),
      );
      paramRows.append(row);
      for (const f of row.querySelectorAll('.tt-pole')) fitPole(f);
    });
    updateNote();
    paramAdd.hidden = !editable || state.params.length >= MAX_RANK;
  }

  function poleText(v) {
    const t = document.createElement('span');
    t.className = 'tt-pole-text';
    t.textContent = v || '—';
    return t;
  }

  function updateNote() {
    const text = !editable ? '' : !state.params.length
      ? 'Add a parameter to spread the ideas along a line.'
      : shownParams().some((p) => !p.left && !p.right)
        ? (rank === 1
          ? 'Name the two ends of the line, in your own words. Then drag ideas from the tray onto it.'
          : 'Name the two ends of the new axis.')
        : '';
    paramsNote.textContent = text;
    paramsNote.hidden = !text;
  }

  // Where `field-sizing: content` is missing, size the field to its wrapped text.
  function fitPole(f) {
    if (CSS.supports('field-sizing', 'content')) return;
    f.style.height = 'auto';
    f.style.height = f.scrollHeight + 'px';
  }

  function pole(p, side, i) {
    const f = document.createElement('textarea');   // a field that wraps; Enter still just finishes
    f.rows = 1;
    f.className = 'tt-pole';
    f.dataset.side = side;
    f.maxLength = 40;
    f.spellcheck = false;
    f.value = p[side];
    f.placeholder = side === 'left' ? 'left end' : 'right end';
    f.setAttribute('aria-label', `Parameter ${i + 1}, ${side} end`);
    f.setAttribute('enterkeyhint', 'done');
    return f;
  }

  function addParam() {
    if (state.params.length >= MAX_RANK) return;
    const p = newParam();
    state.params.push(p);
    if (state.params.length > rank) setRank(state.params.length);   // which draws the new axis and asks for its names
    else renderParams();
    const f = paramRows.querySelector(`[data-param="${CSS.escape(p.id)}"] .tt-pole`);
    if (f && !coarse.matches) f.focus({ preventScroll: true });
    announce(`Parameter ${state.params.length} added. Name its two ends.`);
  }

  function removeParam(p) {
    const i = state.params.indexOf(p);
    if (i < 0) return;
    const name = p.left || p.right ? `${p.left || '—'} to ${p.right || '—'}` : `parameter ${i + 1}`;
    // a blank parameter holding no values was never in the saved copy, so
    // there is nothing to undo about removing it
    const mattered = p.left || p.right || state.items.some((it) => isNum(it.scores[p.id]));
    state.params.splice(i, 1);
    for (const it of state.items) delete it.scores[p.id];
    if (finishEdit) finishEdit();
    save();
    if (state.params.length < dims()) setRank(state.params.length);
    else { renderParams(); redraw(500); }
    if (mattered) showToast(`Removed ${name}`);
    else announce(`Removed ${name}`);
  }

  paramAdd.addEventListener('click', addParam);

  paramsBox.addEventListener('input', (e) => {
    const f = e.target.closest('.tt-pole');
    if (!f) return;
    const p = paramOf(f);
    if (!p) return;
    p[f.dataset.side] = word(f.value);
    fitPole(f);
    save(`pole:${p.id}:${f.dataset.side}`);
    for (const s of document.querySelectorAll(`.tt-slider[data-param="${CSS.escape(p.id)}"]`)) decorateSlider(s, p);
    updateNote();
    kick();
  });

  paramsBox.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('.tt-pole')) { e.preventDefault(); e.target.blur(); }
  });

  paramsBox.addEventListener('click', (e) => {
    const b = e.target.closest('.tt-swap, .tt-param-remove');
    if (!b) return;
    const p = paramOf(b);
    if (!p) return;
    if (b.matches('.tt-param-remove')) { removeParam(p); return; }
    [p.left, p.right] = [p.right, p.left];
    // the words change ends, so every value changes sign and nothing moves in meaning
    for (const it of state.items) if (isNum(it.scores[p.id])) it.scores[p.id] = -it.scores[p.id];
    renderParams();
    commit({ dur: 500 });
    const again = paramRows.querySelector(`[data-param="${CSS.escape(p.id)}"] .tt-swap`);
    if (again) again.focus();
  });

  /* ── Panel: the list ── */

  // In the list the words bring the idea's card up in the scene; on the card they edit.
  function textButton(item, isCard) {
    if (!editable) {
      const t = document.createElement('p');
      t.className = 'tt-text is-static';
      t.textContent = item.text;
      return t;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tt-text';
    b.textContent = item.text;
    b.title = isCard ? 'Edit' : 'Show its card';
    return b;
  }

  // The spoken names of a row's controls, which carry the idea's text.
  function describe(el, item) {
    const grip = el.querySelector('.tt-grip');
    if (grip) grip.setAttribute('aria-label', `Move “${item.text}”. Drag, or press the up and down arrow keys.`);
    el.querySelector('.tt-check .tt-sr').textContent = `${editable || item.done ? 'Done' : 'Not done'}: ${item.text}`;
    const remove = el.querySelector('.tt-remove');
    if (remove) remove.setAttribute('aria-label', `Remove “${item.text}”`);
    const pencil = el.querySelector('.tt-pencil');
    if (pencil) pencil.setAttribute('aria-label', `Edit “${item.text}”`);
  }

  function row(item, isCard) {
    const el = document.createElement(isCard ? 'div' : 'li');
    el.className = 'tt-item' + (item.done ? ' is-done' : '');
    el.dataset.id = item.id;

    if (!isCard && editable) {
      const grip = document.createElement('button');
      grip.type = 'button';
      grip.className = 'tt-grip';
      grip.append(gripIcon());
      el.append(grip);
    }

    const check = document.createElement('label');
    check.className = 'tt-check';
    const tick = document.createElement('input');
    tick.type = 'checkbox';
    tick.checked = item.done;
    tick.disabled = !editable;
    const box = document.createElement('span');
    box.className = 'tt-box';
    box.append(checkIcon());
    const name = document.createElement('span');
    name.className = 'tt-sr';
    check.append(tick, box, name);

    const body = document.createElement('div');
    body.className = 'tt-body';
    body.append(textButton(item, isCard));
    const ps = shownParams();
    if (ps.length) {
      const sl = document.createElement('div');
      sl.className = 'tt-sliders';
      for (const p of ps) sl.append(slider(item, p));
      body.append(sl);
    }

    el.append(check, body);
    if (editable) {
      // the cross, and under it the pencil that edits the words
      const acts = document.createElement('div');
      acts.className = 'tt-actions';
      const pencil = iconButton('tt-pencil', '', pencilIcon);
      pencil.title = 'Edit';
      acts.append(iconButton('tt-remove', '', crossIcon), pencil);
      el.append(acts);
    }
    describe(el, item);
    return el;
  }

  function slider(item, p) {
    const s = document.createElement('div');
    s.className = 'tt-slider';
    s.dataset.param = p.id;
    s.setAttribute('role', 'slider');
    if (canPlace()) s.tabIndex = 0;
    else { s.setAttribute('aria-readonly', 'true'); s.classList.add('is-static'); }
    s.setAttribute('aria-valuemin', '-1');
    s.setAttribute('aria-valuemax', '1');
    const l = document.createElement('span');
    l.className = 'tt-slider-pole';
    const track = document.createElement('span');
    track.className = 'tt-slider-track';
    const thumb = document.createElement('span');
    thumb.className = 'tt-slider-thumb';
    track.append(thumb);
    const r = document.createElement('span');
    r.className = 'tt-slider-pole';
    s.append(l, track, r);
    decorateSlider(s, p, item.scores[p.id]);
    return s;
  }

  function decorateSlider(s, p, v) {
    if (v === undefined) {
      const host = s.closest('.tt-item');
      const item = host && byId(host.dataset.id);
      v = item ? item.scores[p.id] : undefined;
    }
    const has = isNum(v);
    const poles = s.querySelectorAll('.tt-slider-pole');
    poles[0].textContent = p.left || '—';
    poles[1].textContent = p.right || '—';
    s.classList.toggle('is-unset', !has);
    s.querySelector('.tt-slider-thumb').style.setProperty('--v', `${((has ? v : 0) + 1) * 50}%`);
    s.setAttribute('aria-label', `${p.left || 'left end'} to ${p.right || 'right end'}`);
    if (has) {
      s.setAttribute('aria-valuenow', v.toFixed(2));
      const side = v < 0 ? p.left : p.right;
      s.setAttribute('aria-valuetext', v === 0 ? 'in the middle' : `${Math.round(Math.abs(v) * 100)}% toward ${side || (v < 0 ? 'the left end' : 'the right end')}`);
    } else {
      s.removeAttribute('aria-valuenow');
      s.setAttribute('aria-valuetext', 'not placed');
    }
  }

  function tally() {
    const total = state.items.length;
    const done = state.items.filter((i) => i.done).length;
    const shown = state.items.filter(passes).length;
    count.textContent = !total ? ''
      : lens.filter === 'all' ? `${done} of ${total} done`
      : `${shown} of ${total} shown`;
    empty.hidden = shown > 0;
    empty.textContent = total
      ? (lens.filter === 'done' ? 'Nothing is done yet.' : 'Everything is done.')
      : editable ? 'Nothing out here yet. Add the first idea above.' : 'Nothing here yet.';
  }

  const rows = new Map();   // id → { el, key }: the list's rows, and what each was built from
  let listStale = true;     // the list has fallen behind while the panel was shut

  // Everything a row shows. While it stays the same, so does the row.
  const rowKey = (item) => JSON.stringify([editable, canPlace(), item.text, item.done,
    shownParams().map((p) => [p.id, p.left, p.right, isNum(item.scores[p.id]) ? item.scores[p.id] : null])]);

  // Behind a shut panel the list waits, and is drawn when the panel opens.
  // Only rows that changed are built again; the others are moved if need be.
  function renderList() {
    listStale = !panelOpen;
    if (listStale) return;
    const items = viewItems(), ids = new Set(items.map((it) => it.id));
    for (const [id, r] of rows) if (!ids.has(id)) { r.el.remove(); rows.delete(id); }
    let at = list.firstElementChild;
    for (const item of items) {
      const key = rowKey(item);
      let r = rows.get(item.id);
      if (!r || r.key !== key) {
        const el = row(item);
        if (r) {
          if (at === r.el) at = el;
          r.el.replaceWith(el);
        }
        r = { el, key };
        rows.set(item.id, r);
      }
      r.el.classList.toggle('is-focus', item.id === focusId);
      r.el.classList.toggle('is-hover', item.id === hoverId);
      if (r.el === at) at = at.nextElementSibling;
      else list.insertBefore(r.el, at);
    }
    list.classList.toggle('is-fixed', !inOwnOrder());
    renderLens();
    tally();
  }

  // focus: { id, sel, host } of the control to put the cursor back on.
  // An edit still open is finished first, so nothing typed is lost.
  function render(focus) {
    if (finishEdit) finishEdit();
    syncNodes();
    renderList();
    renderCard();
    renderTray();
    if (focus) {
      const host = focus.host === 'card' ? card : list;
      const el = host.querySelector(`[data-id="${CSS.escape(focus.id)}"] ${focus.sel}`);
      if (el) el.focus({ preventScroll: true });
    }
  }

  // Every change goes the same way: save it, redraw the words, move the dots.
  function commit({ dur = 400, focus, merge } = {}) {
    if (finishEdit) finishEdit();
    save(merge);
    redraw(dur, focus);
  }

  // The dots, then the words.
  function redraw(dur, focus) {
    relayout({ dur });
    render(focus);
  }

  function announce(msg) {
    live.textContent = '';
    requestAnimationFrame(() => { live.textContent = msg; });
  }

  /* ── Show and sort: a view of the list, never saved to it ──
     The filter takes ideas out of the list and the scene alike; the sort
     orders the list (and the rank-0 spiral, from its middle out). */

  const passes = (it) => lens.filter === 'all' || (lens.filter === 'done') === it.done;

  // The parameter being sorted by, or null (a sort by one that is gone falls back to your order).
  const sortParam = () => (lens.sort === 'mine' || lens.sort === 'added') ? null
    : state.params.find((p) => p.id === lens.sort) || null;

  const sortKind = () => lens.sort === 'added' ? 'added' : sortParam() ? 'param' : 'mine';

  // Everything shown, in your own order: only then can rows be dragged.
  const inOwnOrder = () => lens.filter === 'all' && sortKind() === 'mine';

  // The ideas the filter lets through, in the chosen order. Ideas with no
  // date count as the oldest; ideas with no value on the parameter go last
  // either way round; ties keep your order.
  function viewItems() {
    const pos = new Map(state.items.map((it, i) => [it.id, i]));
    const out = state.items.filter(passes);
    const kind = sortKind();
    if (kind === 'mine') return out;
    const p = sortParam();
    const key = kind === 'added'
      ? (it) => { const t = Date.parse(it.added); return isNaN(t) ? -Infinity : t; }
      : (it) => (isNum(it.scores[p.id]) ? it.scores[p.id] : null);
    const sign = lens.desc ? -1 : 1;
    return out.sort((a, b) => {
      const ka = key(a), kb = key(b);
      if (ka === null || kb === null) {
        if (ka !== kb) return ka === null ? 1 : -1;
      } else if (ka !== kb) return sign * (ka - kb);
      return pos.get(a.id) - pos.get(b.id);
    });
  }

  function storeLens() {
    try { localStorage.setItem(LENS, JSON.stringify(lens)); } catch { /* kept for this visit only */ }
  }

  // up and down: the button turns the order round
  const flipIcon = () => svg('0 0 12 12', 12, (sv) => {
    shape(sv, 'path', { d: 'M4 10V2M1.8 4.2 4 2l2.2 2.2M8 2v8M5.8 7.8 8 10l2.2-2.2', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  });

  const poleName = (p, side) => p[side] || (side === 'left' ? 'left end' : 'right end');

  let sortSig = '';   // the options last built, so a redraw leaves an open menu alone

  function renderLens() {
    for (const b of filterBtns) b.setAttribute('aria-checked', String(b.dataset.filter === lens.filter));
    // numbered as in the panel; a parameter with no names yet has nothing to sort by
    const opts = [['mine', 'Your order'], ['added', 'Recently added']];
    state.params.forEach((p, i) => { if (p.left || p.right) opts.push([p.id, `Parameter ${i + 1}`]); });
    const sig = JSON.stringify(opts);
    if (sig !== sortSig) {
      sortSig = sig;
      sortSel.textContent = '';
      for (const [v, label] of opts) sortSel.append(new Option(label, v));
    }
    const kind = sortKind();
    sortSel.value = kind === 'param' ? lens.sort : kind;
    sortDir.hidden = kind === 'mine';
    if (kind === 'mine') return;
    // a parameter shows the side the list starts from: its right end when
    // "desc" (the highest values), its left end otherwise
    const p = sortParam();
    const [first, other] = kind === 'added'
      ? (lens.desc ? ['Newest first', 'Oldest first'] : ['Oldest first', 'Newest first'])
      : (lens.desc ? [poleName(p, 'right'), poleName(p, 'left')] : [poleName(p, 'left'), poleName(p, 'right')]);
    const label = document.createElement('span');
    label.className = 'tt-sort-dir-word';
    label.textContent = first;
    sortDir.textContent = '';
    sortDir.append(flipIcon(), label);
    const said = kind === 'added' ? first : `“${first}” first`;
    sortDir.title = `${said}. Click for ${kind === 'added' ? other.toLowerCase() : `“${other}” first`}.`;
    sortDir.setAttribute('aria-label', `${said}. Flip the order.`);
  }

  function applyLens(note) {
    storeLens();
    if (focusId && !passes(byId(focusId) || {})) setFocus(null, true);
    redraw(500);
    if (note) announce(note);
  }

  for (const b of filterBtns) {
    b.addEventListener('click', () => {
      if (lens.filter === b.dataset.filter) return;
      lens.filter = b.dataset.filter;
      applyLens(`Showing ${b.textContent.toLowerCase()}`);
    });
  }

  sortSel.addEventListener('change', () => {
    lens.sort = sortSel.value;
    lens.desc = lens.sort === 'added';   // newest first; a parameter starts from its left end
    applyLens(`Sorted by ${sortSel.selectedOptions[0].textContent}`);
  });

  sortDir.addEventListener('click', () => {
    lens.desc = !lens.desc;
    applyLens();
    announce(sortDir.getAttribute('aria-label').replace('. Flip the order.', ''));
  });

  // A new idea is never done, so a "Done" filter would hide it the moment it is made.
  function showAddedIdeas() {
    if (lens.filter !== 'done') return;
    lens.filter = 'all';
    storeLens();
  }

  /* ── Add ── */

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!editable) return;
    const text = input.value.trim().slice(0, 300);
    if (!text) return;
    state.items.unshift({ id: uid(), text, done: false, scores: {}, added: new Date().toISOString() });
    showAddedIdeas();
    commit({ dur: 500 });
    input.value = '';
    announce(`Added “${text}”`);
  });

  /* ── Check off, edit, remove, set a value: the same in the list and the card ── */

  function onChange(e) {
    if (!editable || !e.target.matches('.tt-check input')) return;
    const el = e.target.closest('.tt-item');
    const item = byId(el.dataset.id);
    if (!item) return;
    item.done = e.target.checked;
    save();
    if (!passes(item)) {
      // the filter no longer shows it: it leaves the list and the scene
      if (focusId === item.id) setFocus(null, true);
      redraw(400);
      announce(`${item.done ? 'Done' : 'Not done'}: “${item.text}”, now hidden by the filter`);
      return;
    }
    render({ id: item.id, sel: '.tt-check input', host: el.parentElement === card ? 'card' : 'list' });
    kick();
  }

  function onClick(e) {
    if (!editable) return;
    const text = e.target.closest('.tt-text');
    if (text) {
      const el = text.closest('.tt-item');
      return el.parentElement === card ? startEdit(el) : showCard(el.dataset.id);
    }
    const pencil = e.target.closest('.tt-pencil');
    if (pencil) return startEdit(pencil.closest('.tt-item'), true);
    const remove = e.target.closest('.tt-remove');
    if (remove) {
      if (remove === asking) return removeItem(remove.closest('.tt-item').dataset.id);
      return askRemove(remove);
    }
  }

  // A row picked in the list: its node in the scene opens its card, as if clicked there.
  function showCard(id) {
    if (!byId(id)) return;
    if (rank === 0 && !open) bloom();
    if (rank === TIME_RANK) timeOf(id);   // not here yet: go to when it is
    const t = trayNodes.querySelector(`.tt-tray-node[data-id="${CSS.escape(id)}"]`);
    if (t && !tray.hidden) t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (focusId === id) cardKey = null;   // already up: put it back beside its node
    else setFocus(id);
    if (narrow.matches) setPanel(false);   // on a phone the sheet would cover the card
    kick();
  }

  /* Remove asks first: the cross turns into "Delete?", and only a second press removes. */

  let asking = null;       // the remove button waiting for its second press
  let askTimer = 0;

  function askRemove(btn) {
    stopAsking();
    const item = byId(btn.closest('.tt-item').dataset.id);
    if (!item) return;
    asking = btn;
    btn.classList.add('is-asking');
    btn.textContent = 'Delete?';
    btn.setAttribute('aria-label', `Delete “${item.text}”? Press again to delete, Escape to keep it.`);
    btn.focus({ preventScroll: true });
    askTimer = setTimeout(stopAsking, 4000);
  }

  function stopAsking() {
    clearTimeout(askTimer);
    const btn = asking;
    asking = null;
    if (!btn || !btn.isConnected) return;
    btn.classList.remove('is-asking');
    btn.textContent = '';
    btn.append(crossIcon());
    const item = byId(btn.closest('.tt-item').dataset.id);
    if (item) btn.setAttribute('aria-label', `Remove “${item.text}”`);
  }

  // a press anywhere else, or Escape, keeps the idea
  document.addEventListener('pointerdown', (e) => {
    if (asking && !asking.contains(e.target)) stopAsking();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (asking && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); const b = asking; stopAsking(); if (b.isConnected) b.focus(); }
  }, true);

  for (const host of [list, card]) {
    host.addEventListener('change', onChange);
    host.addEventListener('click', onClick);
    host.addEventListener('pointerdown', onSliderDown);
    host.addEventListener('keydown', onSliderKey);
  }

  let finishEdit = null;   // ends the edit in progress, if there is one

  function startEdit(el, selectAll) {
    const item = byId(el.dataset.id);
    if (!item) return;
    if (finishEdit) finishEdit();
    const btn = el.querySelector('.tt-text');
    const field = document.createElement('input');
    field.type = 'text';
    field.className = 'tt-edit';
    field.maxLength = 300;
    field.value = item.text;
    field.setAttribute('aria-label', 'Edit idea');
    field.setAttribute('enterkeyhint', 'done');
    btn.replaceWith(field);
    field.focus();
    if (selectAll) field.select();
    else field.setSelectionRange(field.value.length, field.value.length);

    // Only the field is swapped back, never the whole list, so a click that
    // ended the edit still lands on whatever it was aimed at.
    let finished = false;
    const finish = (keep, refocus) => {
      if (finished) return;
      finished = true;
      if (finishEdit === done) finishEdit = null;
      const v = field.value.trim();
      const changed = keep && v && v !== item.text;
      if (changed) {
        item.text = v;
        save();
        describe(el, item);
      }
      const b = textButton(item, el.parentElement === card);
      field.replaceWith(b);
      if (refocus) b.focus();
      if (changed) {
        const other = el.parentElement === card ? list : card;
        const twin = other.querySelector(`[data-id="${CSS.escape(item.id)}"] .tt-text`);
        if (twin) twin.textContent = item.text;
        renderTray();
        kick();
      }
    };
    const done = () => finish(true, false);
    finishEdit = done;

    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true, true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false, true); }
    });
    field.addEventListener('blur', done);
  }

  function removeItem(id) {
    stopAsking();
    const i = indexOf(id);
    if (i < 0) return;
    const [item] = state.items.splice(i, 1);
    if (focusId === id) setFocus(null, true);
    const next = state.items[i] || state.items[i - 1];
    commit({ dur: 400, focus: next ? { id: next.id, sel: '.tt-text', host: 'list' } : null });
    if (!next) input.focus();
    showToast(`Removed “${item.text}”`);
  }

  function showToast(msg) {
    toastMsg.textContent = msg;
    toast.hidden = false;
    announce(`${msg}. Undo is available.`);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 7000);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toast.hidden = true;
  }

  undoBtn.addEventListener('click', undo);

  /* Sliders: drag along the hairline, or use the arrow keys. */

  let sliding = false;

  function sliderValue(s, clientX) {
    const r = s.querySelector('.tt-slider-track').getBoundingClientRect();
    return round3(clamp(((clientX - r.left) / r.width) * 2 - 1, -1, 1));
  }

  const sliderFocus = (s, item, p) => ({ id: item.id, sel: `.tt-slider[data-param="${CSS.escape(p.id)}"]`, host: s.closest('.tt-card') ? 'card' : 'list' });

  // live: the thumb and the dot follow, but nothing is saved yet.
  // glide: the first press on the hairline eases the node over to it; every
  // move after that follows the pointer with no delay at all.
  function setScore(item, p, v, { live = false, glide = false, focus } = {}) {
    if (v === null) delete item.scores[p.id]; else item.scores[p.id] = v;
    for (const s of document.querySelectorAll(`.tt-item[data-id="${CSS.escape(item.id)}"] .tt-slider[data-param="${CSS.escape(p.id)}"]`)) decorateSlider(s, p, v === null ? undefined : v);
    // the node slides to its new place, except under a dragging pointer, which it follows live
    const n = nodes.get(item.id);
    const a = shownParams().indexOf(p);
    if (live) {
      if (n && n.shown && v !== null && a >= 0 && !(rank === 1 && a > 0)) {
        if (glide) {
          const from = n.pos[a];
          tween({ tag: 'glide', dur: 220, step: (t) => { n.pos[a] = from + (v - from) * t; } });
        } else {
          cancel('glide');
          n.pos[a] = v;
        }
      }
      kick();
    } else commit({ dur: 450, focus });
  }

  function onSliderDown(e) {
    const s = e.target.closest('.tt-slider');
    if (!s || !canPlace() || sliding || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const item = byId(s.closest('.tt-item').dataset.id);
    const p = paramOf(s);
    if (!item || !p) return;
    e.preventDefault();
    s.setPointerCapture(e.pointerId);
    s.classList.add('is-dragging');
    sliding = true;
    setScore(item, p, sliderValue(s, e.clientX), { live: true, glide: true });
    const move = (ev) => setScore(item, p, sliderValue(s, ev.clientX), { live: true });
    const up = () => {
      s.removeEventListener('pointermove', move);
      s.removeEventListener('pointerup', up);
      s.removeEventListener('pointercancel', up);
      s.classList.remove('is-dragging');
      sliding = false;
      setScore(item, p, item.scores[p.id], { focus: sliderFocus(s, item, p) });
      announce(`${item.text}: ${s.getAttribute('aria-valuetext')}`);
    };
    s.addEventListener('pointermove', move);
    s.addEventListener('pointerup', up);
    s.addEventListener('pointercancel', up);
  }

  function onSliderKey(e) {
    const s = e.target.closest('.tt-slider');
    if (!s || !canPlace()) return;
    const item = byId(s.closest('.tt-item').dataset.id);
    const p = paramOf(s);
    if (!item || !p) return;
    const cur = isNum(item.scores[p.id]) ? item.scores[p.id] : 0;
    let v;
    switch (e.key) {
      case 'ArrowLeft': case 'ArrowDown': v = clamp(cur - 0.05, -1, 1); break;
      case 'ArrowRight': case 'ArrowUp': v = clamp(cur + 0.05, -1, 1); break;
      case 'Home': v = -1; break;
      case 'End': v = 1; break;
      case 'Backspace': case 'Delete': v = null; break;
      default: return;
    }
    e.preventDefault();
    setScore(item, p, v === null ? null : round3(v), { focus: sliderFocus(s, item, p) });
  }

  /* ── Reorder with the keyboard ── */

  list.addEventListener('keydown', (e) => {
    const grip = e.target.closest('.tt-grip');
    if (!grip || !editable || !inOwnOrder()) return;
    const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!d) return;
    e.preventDefault();
    const id = grip.closest('.tt-item').dataset.id;
    const i = indexOf(id);
    const j = i + d;
    if (j < 0 || j >= state.items.length) return;
    const [item] = state.items.splice(i, 1);
    state.items.splice(j, 0, item);
    commit({ dur: 400, focus: { id, sel: '.tt-grip', host: 'list' } });
    announce(`Moved to ${j + 1} of ${state.items.length}`);
  });

  /* ── Reorder by dragging ──
     Pointer events, so a mouse and a finger work the same. The row follows
     the pointer; when its middle passes a neighbour's middle it swaps places
     in the list, and the neighbours slide to their new spots. */

  let rowDrag = null;
  const panelScroll = document.querySelector('.tt-panel-scroll');

  list.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.tt-grip');
    if (!grip || rowDrag || !inOwnOrder()) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const li = grip.closest('.tt-item');
    const listTop = list.getBoundingClientRect().top;
    // Capture on the list, not the grip: moving the row in the page would
    // make the browser drop a capture held by anything inside it.
    list.setPointerCapture(e.pointerId);
    rowDrag = {
      li,
      y: e.clientY,
      grab: e.clientY - (listTop + li.offsetTop),
      from: [...list.children].indexOf(li),
      raf: 0,
    };
    li.classList.add('is-dragging');
    document.body.classList.add('tt-dragging');
    list.addEventListener('pointermove', onRowMove);
    list.addEventListener('pointerup', endRowDrag);
    list.addEventListener('pointercancel', endRowDrag);
    list.addEventListener('lostpointercapture', endRowDrag);
    rowDrag.raf = requestAnimationFrame(autoScroll);
  });

  function onRowMove(e) {
    if (!rowDrag) return;
    rowDrag.y = e.clientY;
    placeRow();
  }

  function placeRow() {
    const { li } = rowDrag;
    const top = rowDrag.y - list.getBoundingClientRect().top - rowDrag.grab;
    const mid = top + li.offsetHeight / 2;

    let before = null;
    for (const s of list.children) {
      if (s === li) continue;
      if (mid < s.offsetTop + s.offsetHeight / 2) { before = s; break; }
    }

    if (li.nextElementSibling !== before) {
      const others = [...list.children].filter((s) => s !== li);
      const was = new Map(others.map((s) => [s, s.getBoundingClientRect().top]));
      list.insertBefore(li, before);
      if (!reduced.matches) {
        for (const s of others) {
          s.getAnimations().forEach((a) => a.cancel());
          const dy = was.get(s) - s.getBoundingClientRect().top;
          if (dy) s.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }],
            { duration: 170, easing: 'cubic-bezier(.2,.7,.3,1)' });
        }
      }
    }

    li.style.transform = `translateY(${top - li.offsetTop}px)`;
  }

  // Near the top or bottom of the panel, keep scrolling so a row can be
  // carried past what is on screen.
  function autoScroll() {
    if (!rowDrag) return;
    const edge = 72;
    const r = panelScroll.getBoundingClientRect();
    let v = 0;
    if (rowDrag.y < r.top + edge) v = -(r.top + edge - rowDrag.y) / 5;
    else if (rowDrag.y > r.bottom - edge) v = (rowDrag.y - (r.bottom - edge)) / 5;
    if (v) {
      panelScroll.scrollBy(0, v);
      placeRow();
    }
    rowDrag.raf = requestAnimationFrame(autoScroll);
  }

  function endRowDrag() {
    if (!rowDrag) return;
    const d = rowDrag;
    rowDrag = null;
    cancelAnimationFrame(d.raf);
    list.removeEventListener('pointermove', onRowMove);
    list.removeEventListener('pointerup', endRowDrag);
    list.removeEventListener('pointercancel', endRowDrag);
    list.removeEventListener('lostpointercapture', endRowDrag);

    const offset = d.li.style.transform;
    d.li.style.transform = '';
    if (offset && !reduced.matches) {
      d.li.animate([{ transform: offset }, { transform: 'none' }], { duration: 140, easing: 'ease-out' });
    }
    d.li.classList.remove('is-dragging');
    document.body.classList.remove('tt-dragging');

    const order = [...list.children].map((s) => s.dataset.id);
    state.items = order.map((id) => byId(id)).filter(Boolean);
    const to = order.indexOf(d.li.dataset.id);
    if (to !== d.from) {
      save();
      relayout({ dur: 400 });
      announce(`Moved to ${to + 1} of ${state.items.length}`);
    }
  }

  /* ── Foot: what the page says about the list, and the owner's door ── */

  const statusActs = $('tt-status-acts');
  const ownerBtn = $('tt-owner');
  const signin = $('tt-signin');
  const password = $('tt-password');
  const signinNote = $('tt-signin-note');

  let confirmed = '';      // the payload the server is known to hold

  const when = (iso, withTime) => {
    const d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return '';
    const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    return withTime ? `${day}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : day;
  };

  function savedNote() {
    if (!fromServer) return 'The live list couldn’t be reached, so this is the last published copy.';
    if (editable) return savedAt ? `Saved ${when(savedAt, true)}.` : 'Saved.';
    return savedAt ? `Last changed ${when(savedAt)}.` : '';
  }

  // The status line, with buttons for whatever it asks of the owner.
  function setStatus(text, acts = []) {
    showPlanSave();
    status.textContent = text;
    statusActs.textContent = '';
    for (const [label, fn] of acts) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tt-quiet';
      b.textContent = label;
      b.addEventListener('click', () => { setStatus(editable ? 'Saving…' : savedNote()); fn(); });
      statusActs.append(b);
    }
    statusActs.hidden = !acts.length;
  }

  async function copyText(text, okNote) {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(okNote);
    } catch {
      setStatus('This browser blocked copying.');
    }
  }

  $('tt-copy').addEventListener('click', () => {
    copyText(JSON.stringify(payload(), null, 2) + '\n', editable
      ? 'Copied. Pasted into todo-tensor/list.json, it becomes the copy shown when the server is down.'
      : 'Copied.');
  });

  $('tt-link').addEventListener('click', () => {
    copyText(shareLink(), 'Link copied. It opens the page at this rank, on the idea that is open.');
  });

  // Turn the editing controls on or off, and draw everything again to match.
  function setEditable(on) {
    editable = on;
    document.body.classList.toggle('tt-readonly', !on);
    ownerBtn.textContent = owner ? 'Sign out' : 'Owner sign-in';
    if (finishEdit) finishEdit();
    hideToast();
    if (!on) {
      clearTimeout(saveTimer);
      undoJSON = null;
      // blank parameters were only ever the owner's scaffolding
      const keep = payload().params.length;
      state.params.length = Math.min(state.params.length, keep);
      if (dims() > state.params.length) setRank(state.params.length);
    } else {
      ensureParams(rank);
    }
    renderParams();
    redraw(300);
  }

  // Put a version of the list from the server on screen, as what it holds.
  function adopt(data, { keepUndo = false, keepDraft = false } = {}) {
    const prev = lastSaved;
    Object.assign(state, clean(data.list));
    rev = data.rev;
    savedAt = data.saved_at || data.savedAt || savedAt;
    lastSaved = confirmed = JSON.stringify(payload());
    if (!keepDraft) dropStore(DRAFT);    // what is on screen is what the server holds (offerKept asks about a draft first)
    undoJSON = keepUndo ? prev : null;   // Cmd/Ctrl+Z brings back what was on screen
    mergeKey = null;
    undone = false;
    if (dims() > state.params.length && !editable) setRank(state.params.length);
    if (editable) ensureParams(rank);
    renderParams();
    redraw(400);
    setStatus(savedNote());
  }

  // Changes this browser kept but the server never got, and lists saved in
  // this browser before there was a server: offered once the owner is in.
  function offerKept() {
    const draft = readStore(DRAFT);
    if (draft && draft.list) {
      const mine = JSON.stringify(clean(draft.list));
      const shown = JSON.stringify(clean(JSON.parse(lastSaved)));
      if (mine === shown) { dropStore(DRAFT); }
      else if (draft.rev === rev) {
        // nothing has been saved since they were made, so they simply go on
        Object.assign(state, clean(draft.list));
        commit({ dur: 400 });
        setStatus('Saving the changes this browser kept from last time…');
        return;
      } else {
        setStatus('This browser kept changes that never reached the server, made before the list was last saved.', [
          ['Use them', () => { Object.assign(state, clean(draft.list)); commit({ dur: 400 }); }],
          ['Throw them away', () => { dropStore(DRAFT); setStatus(savedNote()); }],
        ]);
        return;
      }
    }
    const old = readLegacy();
    if (old && old.items.length && JSON.stringify(old) !== JSON.stringify(clean(JSON.parse(lastSaved)))) {
      const n = old.items.length;
      setStatus(`This browser has a list of ${n} ${n === 1 ? 'idea' : 'ideas'} saved before the list moved to the server.`, [
        ['Put it on the server', () => { LEGACY.forEach(dropStore); Object.assign(state, old); commit({ dur: 500 }); }],
        ['Throw it away', () => { LEGACY.forEach(dropStore); setStatus(savedNote()); }],
      ]);
    }
  }

  function signedOut(note) {
    owner = false;
    csrf = null;
    setEditable(false);
    setStatus(note || savedNote(), note ? [['Sign in', () => openSignin()]] : []);
  }

  function openSignin() {
    signin.hidden = false;
    signinNote.textContent = '';
    password.value = '';
    password.focus();
  }

  ownerBtn.addEventListener('click', async () => {
    if (!owner) {
      if (signin.hidden) openSignin();
      else signin.hidden = true;
      return;
    }
    if (lastSaved !== confirmed && !window.confirm('A change hasn’t reached the server yet. Sign out anyway? It stays kept in this browser.')) return;
    try { await api('/logout', { method: 'POST' }); } catch { /* signed out here either way */ }
    signedOut();
    announce('Signed out');
  });

  signin.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = password.value;
    if (!pw) return;
    signinNote.textContent = 'Signing in…';
    let r;
    try {
      r = await api('/login', { method: 'POST', body: { password: pw } });
    } catch {
      r = { status: 0 };
    }
    if (!r.ok) {
      signinNote.textContent = r.status === 401 ? 'That isn’t the password.'
        : r.status === 429 ? 'Too many wrong tries. Wait fifteen minutes, then try again.'
          : 'The server couldn’t be reached.';
      password.select();
      return;
    }
    password.value = '';
    signin.hidden = true;
    owner = true;
    csrf = r.data.csrf;
    if (r.data.plans) plansOk = true;
    // start from what the server holds now, then turn the controls on
    const remote = await readRemote();
    if (!remote) { setStatus('Signed in, but the list couldn’t be loaded, so editing stays off. Reload to try again.'); ownerBtn.textContent = 'Sign out'; return; }
    fromServer = true;
    adopt(remote, { keepDraft: true });
    setEditable(true);
    setStatus(savedNote());
    offerKept();
    announce('Signed in. The list can be edited.');
  });

  // Leaving with a change still on its way: the draft has it, but say so.
  window.addEventListener('beforeunload', (e) => {
    if (editable && lastSaved !== confirmed) { push(); e.preventDefault(); }
  });

  /* ── The corners: rank, faces, panel ── */

  rankBtns.forEach((b) => b.addEventListener('click', () => setRank(+b.dataset.rank)));
  faceBtns.forEach((b) => b.addEventListener('click', () => setFace(b.dataset.face)));

  function setPanel(on) {
    panelOpen = on;
    space.classList.toggle('has-panel', on);
    panelToggle.setAttribute('aria-expanded', String(on));
    const verb = on ? 'Hide' : 'Show';
    panelToggle.setAttribute('aria-label', `${verb} the side panel`);
    panelToggle.title = `${verb} the side panel`;
    if (on && listStale) renderList();
  }

  panelToggle.addEventListener('click', () => setPanel(!panelOpen));

  // Something is being dragged or held, so the keys wait.
  const inHand = () => !!(drag || dialDrag || rowDrag || sliding || clock.press);

  document.addEventListener('keydown', (e) => {
    const t = e.target instanceof Element ? e.target : document.body;
    const typing = t.matches('input, textarea, [role="slider"]');
    if (e.key === 'Escape') {
      if (typing) return;
      if (planId) closePlan(true);
      else if (focusId) { setFocus(null, true); kick(); }
      else if (rank === 0 && open) collapse();
      return;
    }
    if (typing || inHand()) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
    if (mod || e.altKey) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); setRank(rank + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); setRank(rank - 1); }
  });

  /* ── Start ── */

  new ResizeObserver(resize).observe(scene);
  if (document.fonts && document.fonts.load) {
    document.fonts.load(FONT_LABEL).then(() => { widths.clear(); fitCache.clear(); kick(); }).catch(() => {});
  }

  // Coming back with the Back button can bring the page up as it was left:
  // it opens on the closed point then too.
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted || booting) return;
    booting = true;          // no moves, no announcements
    setRank(0);
    collapse();
    setPanel(false);
    booting = false;
  });

  (async () => {
    const q = takeHash();
    let session = null;
    const [remote] = await Promise.all([
      readRemote(),
      api('/session').then((r) => { session = r.ok ? r.data : null; }, () => {}),
    ]);
    if (remote) {
      fromServer = true;
      rev = remote.rev;
      savedAt = remote.savedAt;
      Object.assign(state, remote.list);
    } else {
      Object.assign(state, await readSeed());
    }
    owner = !!(session && session.owner);
    csrf = owner ? session.csrf : null;
    plansOk = !!(session && session.plans);
    editable = owner && fromServer;
    document.body.classList.toggle('tt-readonly', !editable);
    ownerBtn.textContent = owner ? 'Sign out' : 'Owner sign-in';
    lastSaved = confirmed = JSON.stringify(payload());
    syncNodes();
    for (const n of nodes.values()) { n.alpha = 1; n.shown = true; }
    resize();
    relayout({ instant: true });
    renderParams();
    render();
    const r = parseInt(q.get('rank'), 10) || 0;
    if (r) setRank(r);
    const idea = q.get('idea');
    if (idea && byId(idea)) setFocus(idea, true);
    booting = false;
    setStatus(savedNote());
    if (editable) offerKept();
    // one quiet ring, so the point reads as something to open
    tween({
      tag: 'pulse', dur: 1600, delay: 900, ease: linear,
      step: (t) => { pulse = rank === 0 && !open ? t : -1; },
      done: () => { pulse = -1; },
    });
  })();
})();
