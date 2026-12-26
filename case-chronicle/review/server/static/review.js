/* The review: suggestions for a case's pages, to approve, reword or pass.

   Loaded by the review service only, never by the site, and the same for
   every case. Two kinds of page use it. On a case's own page the marks are
   already drawn, and this opens the folds they sit in, makes each one open
   its suggestion, and adds the bar along the foot that steps through them.
   On the list it draws everything.

   window.RV (suggestions.js) is the suggestions as they stand against the
   live pages. window.RV_MINE, written into the page, is what has been
   decided so far. A decision is saved to the server a moment after it is
   made, and is kept in this browser until the server has it.

   Three things here change over time, and each is kept in one place that
   only one function writes to: where saving has got to (`saving`, saver()),
   what is open on a case's page (`view`, show()), and which suggestions the
   list shows (`filters`, choose()). What is on the screen is drawn from those,
   never read back from it. */

(() => {
  'use strict';

  const RV = window.RV;
  const MINE = window.RV_MINE;
  if (!MINE) return;

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* Signed out, or the service is restarting: say so, or the page would
     only look as though it had nothing on it. */
  if (!RV) {
    const lost = document.createElement('p');
    lost.className = 'rv-lost';
    lost.innerHTML = 'The suggestions didn’t load. <button type="button">Try again</button>';
    lost.lastElementChild.addEventListener('click', () => location.reload());
    (document.querySelector('[data-rvx="body"]') || document.body).append(lost);
    return;
  }

  const { meta, items } = RV;
  const byN = new Map(items.map((it) => [it.n, it]));

  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const typing = (el) => !!el?.closest?.('input, textarea, select, [contenteditable]');

  /* A browser's storage, which can be full, or shut in a private window. */
  const keeper = (area) => ({
    get(key, fallback) {
      try {
        const v = window[area].getItem(key);
        return v === null ? fallback : JSON.parse(v);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        if (value === null) window[area].removeItem(key);
        else window[area].setItem(key, JSON.stringify(value));
      } catch { /* kept for this page only */ }
    },
  });
  const store = keeper('localStorage');
  const visit = keeper('sessionStorage');               // this tab, until it is closed
  const DIFF = 'cc-review:diff';
  const FOLDS = 'cc-review:folds';
  const KEYS = 'cc-review:keys';
  const FILTERS = `cc-review:filters:${meta.case}`;
  const UNSENT = `cc-review:unsent:${meta.case}:`;      // and then a suggestion's number
  const DRAFT = `cc-review:draft:${meta.case}:`;
  /* What is kept under a prefix, as [number, value]. */
  function kept(prefix) {
    try {
      return Object.keys(localStorage).filter((k) => k.startsWith(prefix))
        .map((k) => [+k.slice(prefix.length), store.get(k, null)])
        .filter(([n, v]) => byN.has(n) && v !== null);
    } catch {
      return [];
    }
  }

  /* The two things a page draws for itself, set by whichever page this is:
     where saving has got to, and a suggestion that has changed. Kept apart
     so that "Saved" arriving never redraws a button that is being pressed. */
  const page = { status() {}, changed() {} };

  /* What a screen reader is told as it happens. */
  const voice = document.createElement('p');
  voice.className = 'vh';
  voice.setAttribute('aria-live', 'polite');
  document.body.append(voice);
  const say = (text) => { voice.textContent = text; };

  /* ── Where each suggestion stands ── */

  const numbered = (o) => new Map(Object.entries(o).map(([n, p]) => [+n, p]));
  const picks = numbered(MINE.picks);

  /* Key's to decide: its words are on the page and not changed yet. */
  const open = (it) => it.status === 'open' || it.status === 'partial' || it.status === 'passed';
  /* Where one stands until Key says otherwise. */
  const start = (it) => (it.status === 'passed' ? 'passed' : 'waiting');
  /* review.py has the same, for the page of cases. */
  function standing(it) {
    if (it.status === 'applied' || it.status === 'covered') return 'applied';
    if (it.status === 'moved') return 'moved';
    return picks.get(it.n)?.state || start(it);
  }
  const wording = (it) => (open(it) && picks.get(it.n)?.wording) || null;
  const version = (it) => wording(it) || it.try;
  const count = (state, where = () => true) => items.filter((it) => standing(it) === state && where(it)).length;

  function put(n, p) {
    if (!p.wording && p.state === start(byN.get(n))) picks.delete(n);
    else picks.set(n, p);
  }

  /* How the server has one, taken up here if it is news. */
  function adopt(n, theirs) {
    if (!byN.has(n) || unsent.has(n)) return;
    const mine = picks.get(n);
    if (mine?.state === theirs?.state && (mine?.wording || null) === (theirs?.wording || null)) return;
    if (theirs) put(n, theirs);
    else picks.delete(n);
    page.changed(n);
  }

  /* ── Saving ──
     A change is in `unsent`, and in this browser's storage, until the
     server has it. It says only what was changed, the state or the wording,
     so approving on a page left open since this morning doesn't undo a
     rewording made on the phone at noon. Saving is always in one of these
     states, and saver() is the only thing that moves it on:

       idle      nothing to send
       due       something to send, once a moment passes with no more
       sending   on its way
       retry     it didn't arrive; to be sent again, less often each time
       stuck     refused, because this page is out of date
       out       signed out; to be sent once signed in again */
  const PAUSE = 600;
  const MOST = 200;             // changes in one save
  const unsent = new Map();
  const saving = { is: 'idle', timer: 0, wait: 2000, at: '', refused: '', flight: null };
  let old = false;              // the case has changed since this page was made
  let turn = 0;                 // goes up with every change and save, so an answer from before one can be told

  function saver(to, ms = null) {
    clearTimeout(saving.timer);
    if (to !== saving.is && (to === 'out' || to === 'retry' || to === 'stuck')) say(TROUBLE[to]);
    saving.is = to;
    if (ms !== null) saving.timer = setTimeout(send, ms);
    page.status();
  }

  function hold(n, change) {
    if (change) unsent.set(n, change);
    else unsent.delete(n);
    store.set(UNSENT + n, change);
  }

  function decide(n, change) {
    const it = byN.get(n);
    if (!open(it)) return;
    turn++;
    saving.refused = '';
    put(n, { state: standing(it), wording: wording(it), ...change });
    hold(n, { ...unsent.get(n), ...change });
    others?.postMessage({ case: meta.case, n, pick: picks.get(n) || null });
    if (saving.is === 'sending' || saving.is === 'out') page.status();      // it goes when that is over
    else saver('due', PAUSE);
    page.changed(n);
  }

  /* Send what there is to send, which can be nothing by now if another tab
     has taken it over. The promise is done when the answer is in. */
  function send() {
    if (saving.is === 'due' || saving.is === 'retry') {
      if (unsent.size) saving.flight = deliver([...unsent].slice(0, MOST));
      else saver('idle');
    }
    return saving.flight;
  }

  async function deliver(batch) {
    saver('sending');
    const body = JSON.stringify({ changes: batch.map(([n, change]) => ({ n, ...change })) });
    const r = await fetch(`${meta.base}/${meta.case}/picks`, {
      method: 'PUT',
      keepalive: body.length < 20000,                 // outlives the page; a browser allows 64 KB of these
      headers: { 'Content-Type': 'application/json', 'X-Review-CSRF': MINE.csrf },
      body,
    }).catch(() => null);                             // offline, or the service is restarting
    const said = await r?.json().catch(() => null);   // anything but JSON is not from the service
    turn++;
    if (r?.ok && said?.picks) {
      for (const [n, change] of batch) if (unsent.get(n) === change) hold(n, null);     // not if changed again since
      for (const [n, p] of numbered(said.picks)) adopt(n, p.wording || p.state !== start(byN.get(n)) ? p : null);
      saving.wait = 2000;
      saving.at = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const no = Object.entries(said.refused || {});
      if (no.length) giveBack(no, new Map(batch));
      if (unsent.size) saver('due', PAUSE);
      else saver('idle');
      if (no.length) catchUp(true);
    } else if (r?.status === 401) {
      saver('out');
    } else if (r?.status === 404 || (said?.error && r.status < 500)) {
      saver('stuck');
    } else {
      saver('retry', saving.wait);
      saving.wait = Math.min(saving.wait * 2, 60000);
    }
  }

  /* Changes the server would not keep. Words that were typed go back in
     the box they were typed in. */
  function giveBack(no, batch) {
    for (const [n] of no) {
      const words = batch.get(+n)?.wording;
      if (words && byN.has(+n)) { draft(+n, words); page.changed(+n); }
    }
    saving.refused = no.map(([n, why]) => `#${n} wasn’t saved: ${why}.`).join(' ');
    say(saving.refused);
  }

  /* Back to a page that has been out of sight, perhaps since yesterday:
     take up what was decided on another device, find out whether the page
     itself is out of date, and carry on if signed in again elsewhere. */
  let caught = Date.now();
  async function catchUp(now = false) {
    if (!now && saving.is !== 'out' && Date.now() - caught < 3000) return;       // flicking between tabs
    caught = Date.now();
    const asked = turn;
    const r = await fetch(`${meta.base}/${meta.case}/picks`).catch(() => null);
    if (r?.status === 401) {
      if (saving.is !== 'sending') saver('out');
      return;
    }
    const said = r?.ok ? await r.json().catch(() => null) : null;
    if (!said?.picks) return;
    old = said.rev !== MINE.rev;
    if (saving.is === 'out' || saving.is === 'retry') {
      if (unsent.size) saver('due', 0);
      else saver('idle');
    } else {
      page.status();
    }
    if (turn !== asked) return;                       // something was decided while this was on its way
    const theirs = numbered(said.picks);
    for (const n of new Set([...picks.keys(), ...theirs.keys()])) adopt(n, theirs.get(n) || null);
  }

  addEventListener('online', send);
  addEventListener('pagehide', send);
  addEventListener('pageshow', (e) => { if (e.persisted) catchUp(true); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) send(); else catchUp(); });

  /* Another tab has decided something. It does the saving, so anything this
     one still had to send about the same suggestion is out of date. */
  const others = 'BroadcastChannel' in window ? new BroadcastChannel('cc-review') : null;
  others?.addEventListener('message', ({ data }) => {
    if (data.case !== meta.case || !byN.has(data.n)) return;
    turn++;
    unsent.delete(data.n);
    adopt(data.n, data.pick);
  });

  const TROUBLE = {
    out: 'Signed out.',
    retry: 'Not saved yet, trying again.',
    stuck: 'Not saved, because this page is out of date.',
  };
  function statusHtml() {
    const { is, at, refused } = saving;
    const bad = (text, more = '') => `<span class="rv-status is-bad">${text}${more}</span>`;
    const reload = ' <button type="button" data-a="reload">Reload it</button>';
    if (is === 'out') {
      return bad(TROUBLE.out, `${unsent.size ? ' Your last changes are kept in this browser.' : ''} <a href="${esc(meta.room)}">Sign in again</a>`);
    }
    if (is === 'stuck') return bad(TROUBLE.stuck, reload);
    if (refused) return bad(esc(refused));
    if (is === 'retry') return `<span class="rv-status">${TROUBLE.retry}</span>`;
    if (old) return `<span class="rv-status">This page has changed since you opened it.${reload}</span>`;
    if (is === 'idle') return `<span class="rv-status is-calm">${at ? `Saved ${at}` : 'All saved'}</span>`;
    return '<span class="rv-status is-calm">Saving…</span>';
  }

  /* ── Editing ──
     A suggestion is being edited for as long as it has a draft, and not
     otherwise. The draft is kept as it is typed, so stepping on, closing
     the card or losing the page never loses the words. One whose words have
     since gone from the page keeps its draft, for when it is looked at
     again; one already made has no more use for it. */
  const drafts = new Map(kept(DRAFT));
  function draft(n, text) {
    if (text === null) drafts.delete(n);
    else drafts.set(n, text);
    store.set(DRAFT + n, text);
  }
  for (const n of [...drafts.keys()]) if (standing(byN.get(n)) === 'applied') draft(n, null);
  const editing = (it) => open(it) && drafts.has(it.n);
  const tidy = (text) => text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim();

  /* ── Now and Try ── */

  /* The same word diff marks.py uses, for wording typed on the page: runs
     of plain space between two changes count as part of the change. */
  const WORD = /\s+|[\p{L}\p{N}_’'§.-]+|[^\p{L}\p{N}_\s]/gu;      // \w as Python has it, accents and all
  function wordDiff(a, b) {
    const ta = a.match(WORD) || [];
    const tb = b.match(WORD) || [];
    const n = ta.length;
    const m = tb.length;
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        L[i][j] = ta[i] === tb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      }
    }
    const ops = [];
    const push = (same, x, y) => {
      const last = ops[ops.length - 1];
      if (last && last.same === same) { last.a += x; last.b += y; } else ops.push({ same, a: x, b: y });
    };
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && ta[i] === tb[j]) { push(true, ta[i], tb[j]); i++; j++; }
      else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) { push(false, '', tb[j]); j++; }
      else { push(false, ta[i], ''); i++; }
    }
    const merged = [];
    for (const op of ops) {
      const last = merged[merged.length - 1];
      if (last && !last.same && (!op.same || !op.a.trim())) { last.a += op.a; last.b += op.b; }
      else merged.push({ ...op });
    }
    let left = '';
    let right = '';
    for (const op of merged) {
      if (op.same) { left += esc(op.a); right += esc(op.b); continue; }
      if (op.a) left += `<del>${esc(op.a)}</del>`;
      if (op.b) right += `<ins>${esc(op.b)}</ins>`;
    }
    return [left, right];
  }

  function sides(it) {
    if (!wording(it)) return [it.nowHtml, it.tryHtml];
    if (it.kind === 'idea') return [esc(it.now), esc(version(it))];
    return wordDiff(it.now, version(it));
  }

  /* ── One suggestion, drawn the same on the list and on a page ── */

  const LABEL = { waiting: '', approved: 'Approved', passed: 'Passed', applied: 'On the page', moved: 'Needs another look' };
  const label = (it) => (it.status === 'covered' ? 'Covered by a later edit' : LABEL[standing(it)]);

  function headHtml(it) {
    const s = standing(it);
    return `<div class="rv-ch">
        <a class="rv-num rv-${s === 'waiting' ? it.level : s}" href="${esc(meta.list)}#s${it.n}">${it.n}</a>
        <span class="rv-lvl">${esc(label(it) || meta.levels[it.level])}</span>
        ${it.tags.map((t) => `<span class="rv-tag">${esc(t)}</span>`).join('')}
      </div>
      <p class="rv-where">${esc(it.where)}</p>`;
  }

  const pageLinks = (it, names) => names.map((p) => `<a href="${esc(meta.pages[p].url)}#rv-${it.n}">${esc(meta.pages[p].label)}</a>`).join(', ');

  function bodyHtml(it) {
    const s = standing(it);
    const why = `<h5>Why</h5><p class="rv-why">${esc(it.why)}</p>`
      + (it.note ? `<h5>Note</h5><p class="rv-why">${esc(it.note)}</p>` : '');
    if (s === 'applied') {
      return `${it.curHtml ? `<div class="rv-cmp">
          <div><h5>Was</h5><p class="rv-t rv-t-now">${it.wasHtml}</p></div>
          <div><h5>On the page now</h5><p class="rv-t">${it.curHtml}</p></div>
        </div>` : `<h5>Was</h5><p class="rv-t rv-t-now">${esc(it.now)}</p>`}
        ${it.doneNote ? `<p class="rv-made">${esc(it.doneNote)}</p>` : ''}
        <details class="rv-orig"><summary>The suggestion and why</summary><p>${esc(it.try)}</p><p>${esc(it.why)}</p></details>`;
    }
    if (s === 'moved') {
      return `<p class="rv-made">The page has been rewritten here since this was suggested, so it needs another look from Claude first.</p>
        <div class="rv-cmp">
          <div><h5>The page used to say</h5><p class="rv-t rv-t-now">${esc(it.now)}</p></div>
          <div><h5>${it.kind === 'idea' ? 'Idea' : 'Try'}</h5><p class="rv-t">${esc(version(it))}</p></div>
        </div>${why}`;
    }
    const [now, next] = sides(it);
    const own = wording(it);
    const kind = it.kind === 'idea' ? 'Idea' : 'Try';
    return `<div class="rv-cmp">
        <div><h5>Now</h5><p class="rv-t rv-t-now">${now}</p></div>
        <div>${editing(it) ? editorHtml(it) : `<h5>${own ? 'Your version' : kind}</h5><p class="rv-t">${next}</p>
          <div class="rv-ed">
            <button type="button" data-a="edit">${own ? 'Edit again' : 'Edit'}</button>
            ${own ? '<button type="button" data-a="revert">Go back to Claude’s version</button>' : ''}
          </div>
          ${own ? `<details class="rv-orig"><summary>Claude’s version</summary><p>${esc(it.try)}</p></details>` : ''}`}
        </div>
      </div>${why}`;
  }

  /* Approve and Pass. What a pressed one says is what was decided, and
     pressing it again undoes it. */
  function doHtml(it) {
    if (!open(it) || editing(it)) return '';
    const s = standing(it);
    const button = (a, cls, on, name, done) => `<button type="button" class="${cls}${on ? ' is-on' : ''}" data-a="${a}"${on ? ' title="Press again to undo"' : ''}>${on ? done : name}</button>`;
    return `<div class="rv-do">${button('approve', 'rv-yes', s === 'approved', 'Approve', 'Approved')}
        ${button('pass', 'rv-no', s === 'passed', 'Pass', 'Passed')}</div>`;
  }

  function editorHtml(it) {
    const text = drafts.get(it.n);
    const rows = Math.min(14, Math.max(4, Math.ceil(text.length / 52) + text.split('\n').length));
    return `<h5>Your version</h5>
      <textarea class="rv-ta" data-a="words" rows="${rows}" maxlength="8000" aria-label="Your version of suggestion ${it.n}">${esc(text)}</textarea>
      <div class="rv-ed">
        <button type="button" class="rv-go" data-a="save" ${tidy(text) ? '' : 'disabled'}>Approve this wording</button>
        <button type="button" data-a="cancel">Cancel</button>
      </div>`;
  }

  /* Draw a box again with the keyboard left where it was in it. */
  function fill(box, html) {
    const on = box.contains(document.activeElement) ? document.activeElement : null;
    const caret = on?.matches('textarea') ? [on.selectionStart, on.selectionEnd] : null;
    const { a, n } = on?.dataset || {};
    box.innerHTML = html;
    if (!a) return;
    const again = box.querySelector(`[data-a="${a}"]${n ? `[data-n="${n}"]` : ''}:not(:disabled)`);
    again?.focus({ preventScroll: true });
    if (caret && again) again.setSelectionRange(...caret);
  }

  /* What the buttons in a suggestion do. `box` is the element it is in. */
  const focusOn = (box, a) => box.querySelector(`[data-a="${a}"]`)?.focus({ preventScroll: true });
  const toggle = (it, state) => {
    const to = standing(it) === state ? 'waiting' : state;
    decide(it.n, { state: to });
    say(`${it.n} ${to === 'waiting' ? 'is waiting again' : to}.`);
  };
  const ACT = {
    approve: (it) => toggle(it, 'approved'),
    pass: (it) => toggle(it, 'passed'),
    revert: (it) => decide(it.n, { wording: null }),
    edit(it, box) {
      draft(it.n, version(it));
      page.changed(it.n);
      const ta = box.querySelector('.rv-ta');
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    },
    save(it, box) {
      const text = tidy(drafts.get(it.n));
      if (!text) return;                              // an empty box is not a decision
      draft(it.n, null);
      decide(it.n, { state: 'approved', wording: text === it.try ? null : text });
      say(`${it.n} approved with your wording.`);
      focusOn(box, 'approve');
    },
    cancel(it, box) {
      draft(it.n, null);
      page.changed(it.n);
      focusOn(box, 'edit');
    },
  };
  document.addEventListener('input', (e) => {
    const box = e.target.matches?.('.rv-ta') && e.target.closest('[data-n]');
    if (!box) return;
    draft(+box.dataset.n, e.target.value);
    box.querySelector('[data-a="save"]').disabled = !tidy(e.target.value);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || !e.target.matches?.('.rv-ta')) return;
    e.preventDefault();
    e.target.closest('[data-n]').querySelector('[data-a="save"]').click();
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('[data-a="reload"]')) location.reload();
  });

  /* The approvals as a message, for when Claude can't read the server. */
  const COPY = 'Copy approved as text';
  let copied = 0;
  async function copyApproved(button) {
    const list = items.filter((it) => standing(it) === 'approved');
    const own = list.filter(wording);
    let text = `Please make these ${meta.title} changes: ${list.map((it) => it.n).join(', ')}.`;
    if (own.length) text += '\n\nUse my wording for these:\n' + own.map((it) => `\n#${it.n}:\n${wording(it)}`).join('\n');
    let done = 'Copied';
    if (!list.length) done = 'Nothing approved yet';
    else try { await navigator.clipboard.writeText(text); } catch { done = 'Could not copy'; }
    button.textContent = done;
    clearTimeout(copied);
    copied = setTimeout(() => { button.textContent = COPY; }, 1500);
  }

  const setDiff = (on) => {
    store.set(DIFF, on);
    document.body.classList.toggle('rv-plain', !on);
  };
  setDiff(store.get(DIFF, true));

  /* Changes from a visit that ended before the server had them. */
  for (const [n, change] of kept(UNSENT)) {
    unsent.set(n, change);
    put(n, { state: standing(byN.get(n)), wording: wording(byN.get(n)), ...change });
  }

  if (MINE.page === 'list') listPage();
  else if (meta.pages[MINE.page]) casePage(MINE.page);
  if (unsent.size) saver('due', PAUSE);
  else saver('idle');

  /* ═══════════════════════════════════════════════
     The list
     ═══════════════════════════════════════════════ */
  function listPage() {
    const body = document.querySelector('[data-rvx="body"]');
    const lede = document.querySelector('[data-rvx="lede"]');
    const nums = (list) => list.map((it) => `<a href="#s${it.n}">${it.n}</a>`).join(', ');
    const checks = items.filter((it) => it.tags.includes('Check the facts') && open(it));
    const STATES = [['waiting', 'Waiting'], ['approved', 'Approved'], ['passed', 'Passed'],
      ['applied', 'On the pages'], ['moved', 'Need another look'], ['', 'All']];
    const options = (all, names) => `<option value="">${all}</option>${Object.entries(names)
      .map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}`;

    body.innerHTML = `
      <section class="rvx-doors" aria-label="The pages, with the suggestions on them">${Object.entries(meta.pages)
        .map(([k, p]) => `<a href="${esc(p.url)}"><b>${esc(p.label)}</b> <span data-door="${k}"></span></a>`).join('')}</section>
      ${meta.patterns.length ? `<details class="rvx-more"><summary>What keeps coming up</summary>
        <ul class="rvx-pats">${meta.patterns.map(([tag, title, text]) => `<li><h3>${esc(title)}</h3><p>${esc(text)}</p>
          <p class="rvx-nums">${nums(items.filter((it) => it.tags.includes(tag)))}</p></li>`).join('')}</ul></details>` : ''}
      ${checks.length ? `<details class="rvx-more"><summary>Check these against the filings before approving them</summary>
        <ul class="rvx-checks">${checks.map((it) => `<li><a href="#s${it.n}">${it.n}</a> ${esc(it.where)}</li>`).join('')}</ul></details>` : ''}
      <div class="rvx-bar" role="group" aria-label="Which suggestions to show">
        <div class="rvx-states">${STATES.map(([k, name]) => `<button type="button" data-state="${k}">${name} <span></span></button>`).join('')}</div>
        <div class="rvx-tools">
          <label>Find <input type="search" data-f="find" placeholder="words, or #141" autocomplete="off" spellcheck="false"></label>
          <label>Page <select data-f="sec">${options('All pages', meta.sections)}</select></label>
          <label>Level <select data-f="level">${options('All levels', meta.levels)}</select></label>
          <label><input type="checkbox" data-f="diff"> Show changes</label>
          <button type="button" data-a="copy">${COPY}</button>
          <span data-rvx="status"></span>
        </div>
      </div>
      <div class="rvx-items"></div>
      <p class="rvx-none" hidden></p>
      <p class="rvx-out"><button type="button" data-a="signout">Sign out</button></p>`;
    body.querySelector('[data-f="diff"]').checked = store.get(DIFF, true);

    const list = body.querySelector('.rvx-items');
    const none = body.querySelector('.rvx-none');
    const boxes = new Map();

    for (const [sec, name] of Object.entries(meta.sections)) {
      const here = items.filter((it) => it.sec === sec);
      if (!here.length) continue;
      const part = document.createElement('section');
      part.className = 'rvx-sec';
      part.innerHTML = `<h2 class="kicker">${esc(name)}</h2>`;
      for (const it of here) {
        const box = document.createElement('article');
        box.className = 'rvx-item';
        box.id = `s${it.n}`;
        box.dataset.n = it.n;
        boxes.set(it.n, box);
        part.append(box);
      }
      list.append(part);
    }

    function paint(it) {
      const box = boxes.get(it.n);
      box.className = `rvx-item is-${standing(it)} rv-${it.level}`;
      fill(box, `<header>${headHtml(it)}
          <p class="rv-place">${esc(it.place || '')}${it.place ? '. ' : ''}Show it on the ${pageLinks(it, it.pages)}</p>
        </header>${bodyHtml(it)}${doHtml(it)}`);
    }

    /* ── Which ones show ──
       choose() is the only thing that changes this. It is kept for the tab,
       so looking at one on its page and coming back finds the list as it
       was left. */
    const EVERY = { state: 'waiting', sec: '', level: '', find: '' };
    let filters = { ...EVERY, ...visit.get(FILTERS, {}) };
    if (!STATES.some(([k]) => k === filters.state)) filters.state = EVERY.state;
    if (!(filters.sec in meta.sections)) filters.sec = '';
    if (!(filters.level in meta.levels)) filters.level = '';

    /* The ones just decided, or linked to, which stay where they are so the
       list does not jump under the pointer. They go at the next choose(). */
    const stay = new Set();

    function choose(change) {
      filters = { ...filters, ...change };
      visit.set(FILTERS, filters);
      stay.clear();
      controls();
      tally();
      drawRows();
    }

    function controls() {
      for (const f of ['sec', 'level', 'find']) {
        const el = body.querySelector(`[data-f="${f}"]`);
        if (el.value !== filters[f]) el.value = filters[f];
      }
    }

    /* Straight quotes find curly ones. "#141" is that one and no other. */
    const plain = (s) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
    const words = new Map(items.map((it) => [it.n, plain([it.n, it.where, it.now, it.try, it.why, it.note,
      it.doneNote, ...it.tags].filter(Boolean).join('\n'))]));
    function found(it) {
      const want = plain(filters.find).trim();
      if (!want) return true;
      if (/^#\d+$/.test(want)) return it.n === +want.slice(1);
      const text = `${words.get(it.n)}\n${plain(wording(it) || '')}`;
      return want.split(/\s+/).every((w) => text.includes(w));
    }
    const among = (it) => (!filters.sec || it.sec === filters.sec) && (!filters.level || it.level === filters.level) && found(it);
    const shown = (it) => (!filters.state || standing(it) === filters.state) && among(it);

    function drawRows() {
      let any = false;
      for (const it of items) {
        const on = stay.has(it.n) || shown(it);
        boxes.get(it.n).hidden = !on;
        any ||= on;
      }
      for (const part of list.children) part.hidden = !part.querySelector('.rvx-item:not([hidden])');
      none.hidden = any;
      if (any) return;
      const narrowed = filters.sec || filters.level || filters.find;
      none.innerHTML = narrowed ? 'Nothing here matches. <button type="button" data-a="clear">Clear the filters</button>' : 'Nothing here.';
    }

    /* Only the numbers change here; the buttons they are on stay put. */
    function tally() {
      const waiting = count('waiting');
      const approved = count('approved');
      lede.textContent = `${waiting ? `${plural(waiting, 'suggestion is', 'suggestions are')} waiting for you` : 'Nothing is waiting for you'}`
        + `${approved ? `, and ${approved} you’ve approved ${approved === 1 ? 'is' : 'are'} ready for Claude to make` : ''}.`
        + ' Open a page to see each one where it goes, or work through the list.';
      for (const el of body.querySelectorAll('[data-door]')) {
        el.textContent = `${count('waiting', (it) => it.pages.includes(el.dataset.door))} waiting`;
      }
      for (const b of body.querySelectorAll('[data-state]')) {
        const k = b.dataset.state;
        const n = k ? count(k, among) : items.filter(among).length;
        b.lastElementChild.textContent = n;
        b.hidden = k === 'moved' && !n && filters.state !== k;
        b.setAttribute('aria-pressed', filters.state === k);
      }
    }

    page.status = () => { body.querySelector('[data-rvx="status"]').innerHTML = statusHtml(); };
    page.changed = (n) => { paint(byN.get(n)); tally(); drawRows(); };

    body.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const a = b.dataset.a;
      if (b.dataset.state !== undefined) choose({ state: b.dataset.state });
      else if (a === 'clear') { choose({ sec: '', level: '', find: '' }); body.querySelector('[data-f="find"]').focus(); }
      else if (a === 'copy') copyApproved(b);
      else if (a === 'signout') signOut();
      else {
        const box = b.closest('.rvx-item');
        if (!box || !ACT[a]) return;
        stay.add(+box.dataset.n);
        ACT[a](byN.get(+box.dataset.n), box);
      }
    });
    body.addEventListener('input', (e) => {
      const f = e.target.dataset.f;
      if (f === 'diff') setDiff(e.target.checked);
      else if (f) choose({ [f]: e.target.value });
    });
    /* The key that opens the search on every other Chronicle page. */
    document.addEventListener('keydown', (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      e.preventDefault();
      body.querySelector('[data-f="find"]').focus();
    });

    /* A link to one suggestion shows it, whatever the filters say. */
    function toHash() {
      const n = +(/^#s(\d+)$/.exec(location.hash)?.[1] || 0);
      if (!byN.has(n)) return;
      if (!shown(byN.get(n))) stay.add(n);
      drawRows();
      boxes.get(n).scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    addEventListener('hashchange', toHash);
    for (const it of items) paint(it);
    controls();
    tally();
    drawRows();
    toHash();
  }

  async function signOut() {
    if (saving.is === 'sending') await saving.flight;
    await send();
    if (unsent.size && !confirm(`${plural(unsent.size, 'change hasn’t', 'changes haven’t')} been saved. Sign out anyway? `
      + 'They stay in this browser and are saved the next time you sign in here.')) return;
    await fetch(`${meta.base}/logout`, { method: 'POST' }).catch(() => null);         // the cookie goes with the browser
    location.href = meta.room;
  }

  /* ═══════════════════════════════════════════════
     A case's own page, with the marks on it
     ═══════════════════════════════════════════════ */
  function casePage(name) {
    const here = items.filter((it) => it.pages.includes(name) && open(it));
    const folds = store.get(FOLDS, 'open');

    /* Stepping goes down the page, so the order is the marks' own. What a
       page's script draws later has no mark yet and comes last. */
    const mine = new Set(here.map((it) => it.n));
    const drawn = [...document.querySelectorAll('.rv[data-rv]')].map((m) => +m.dataset.rv).filter((n) => mine.has(n));
    const order = [...new Set([...drawn, ...mine])];
    const waiting = (n) => standing(byN.get(n)) === 'waiting';
    /* The next one waiting, down the page or back up it. From one that is
       not on this page, or from none, that is the first or the last. */
    function after(n, dir) {
      const way = dir > 0 ? order : [...order].reverse();
      return way.slice(way.indexOf(n) + 1).find(waiting);
    }

    const ui = document.createElement('div');
    ui.className = 'rv-ui';
    ui.innerHTML = `
      <section class="rv-card" hidden tabindex="-1" aria-label="The suggestion"></section>
      <section class="rv-list" id="rv-list" hidden tabindex="-1" aria-label="Suggestions on this page"></section>
      <div class="rv-bar" role="group" aria-label="Suggestions on this page">
        <button type="button" data-a="prev" aria-label="Previous suggestion">‹</button>
        <button type="button" class="rv-pos" data-a="list" aria-controls="rv-list" aria-expanded="false"></button>
        <button type="button" data-a="next" aria-label="Next suggestion">›</button>
        <button type="button" class="rv-wide" data-a="folds">${folds === 'open' ? 'Folds open' : 'Folds as readers see them'}</button>
        <a href="${esc(meta.list)}">All suggestions</a>
        <span class="rv-wide" data-status></span>
      </div>`;
    document.body.append(ui);
    const card = ui.querySelector('.rv-card');
    const panel = ui.querySelector('.rv-list');
    const pos = ui.querySelector('.rv-pos');

    /* ── What is open ──
       One thing at a time is open over the bar, and show() is the only
       thing that changes it:

         none   nothing, and no suggestion is picked out
         card   suggestion `n`, picked out on the page as well
         list   everything on this page; closing it goes back to the card
                of `n`, if it was opened from one */
    let view = { is: 'none', n: 0 };
    function show(is, n = view.n) {
      const focused = ui.contains(document.activeElement) && !document.activeElement.closest('.rv-bar');
      const moved = n !== view.n;
      view = { is, n: is === 'none' ? 0 : n };
      drawMarks();
      drawBar();
      drawPanel();
      drawCard();
      if (is === 'card' && moved) card.scrollTop = 0;
      /* The keyboard was in something that has just shut. A browser takes a
         moment to notice, so being hidden counts as well as being gone. */
      const now = document.activeElement;
      if (focused && (!ui.contains(now) || now.closest('[hidden]'))) (is === 'card' ? card : is === 'list' ? panel : pos).focus({ preventScroll: true });
      const at = view.n ? `#rv-${view.n}` : /^#rv-\d+$/.test(location.hash) ? '' : location.hash;
      if (at !== location.hash) history.replaceState(history.state, '', location.pathname + location.search + at);
    }
    const back = () => show(view.is === 'list' && view.n ? 'card' : 'none');

    function drawMarks() {
      for (const m of document.querySelectorAll('.rv[data-rv]')) {
        const n = +m.dataset.rv;
        if (!byN.has(n)) continue;
        const s = standing(byN.get(n));
        m.classList.toggle('is-approved', s === 'approved');
        m.classList.toggle('is-passed', s === 'passed');
        m.classList.toggle('is-on', n === view.n);
      }
    }

    function drawBar() {
      const left = order.filter(waiting).length;
      pos.textContent = view.n ? `#${view.n} · ${left} left` : left ? `${left} waiting here` : order.length ? 'All decided here' : 'Nothing to decide';
      pos.setAttribute('aria-expanded', view.is === 'list');
      for (const b of ui.querySelectorAll('[data-a="prev"], [data-a="next"]')) b.disabled = !after(view.n, b.dataset.a === 'next' ? 1 : -1);
    }

    /* Where to go when a page is done: the next one with any waiting. */
    function onward() {
      if (order.some(waiting)) return '';
      const names = Object.keys(meta.pages);
      const at = names.indexOf(name);
      const next = [...names.slice(at + 1), ...names.slice(0, at)]
        .map((k) => [meta.pages[k], count('waiting', (it) => it.pages.includes(k))]).find(([, n]) => n);
      return `<p class="rv-onward">${order.length ? 'That’s everything on this page.' : 'There’s nothing to decide on this page.'} ${next
        ? `Next: <a href="${esc(next[0].url)}">${esc(next[0].label)}</a>, ${next[1]} waiting`
        : `Nothing else is waiting in this case. <a href="${esc(meta.list)}">All suggestions</a>`}</p>`;
    }

    function drawPanel() {
      panel.hidden = view.is !== 'list';
      if (panel.hidden) return;
      const rows = order.map((n) => {
        const it = byN.get(n);
        const s = standing(it);
        const said = [s === 'waiting' ? '' : LABEL[s].toLowerCase(), editing(it) ? 'wording not finished' : ''].filter(Boolean);
        return `<button type="button" data-a="go" data-n="${n}" class="is-${s}${n === view.n ? ' is-on' : ''}">
          <span class="rv-num rv-${s === 'waiting' ? it.level : s}">${n}</span>
          <span class="rv-lw">${[esc(it.where), ...said].join(' · ')}</span>
          <span class="rv-lt">${esc(version(it).split('\n')[0])}</span>
        </button>`;
      });
      const top = panel.scrollTop;
      fill(panel, `<h5>On this page</h5>${onward()}${rows.join('')}
        <label class="rv-keys"><input type="checkbox" data-a="keys" ${store.get(KEYS, true) ? 'checked' : ''}>
          <span>Keys: <kbd>J</kbd> next, <kbd>K</kbd> back, <kbd>A</kbd> approve, <kbd>P</kbd> pass, <kbd>E</kbd> edit, <kbd>Esc</kbd> close</span></label>`);
      panel.scrollTop = top;
    }

    function drawCard() {
      card.hidden = view.is !== 'card';
      if (card.hidden) return;
      const it = byN.get(view.n);
      const also = it.pages.filter((p) => p !== name);
      const place = [it.place, also.length ? `${it.pages.includes(name) ? 'Also on' : 'This belongs to'} the ${pageLinks(it, also)}` : ''];
      card.dataset.n = it.n;
      const step = (a, dir, words, sign) => `<button type="button" data-a="${a}" ${after(it.n, dir) ? '' : 'disabled'} aria-label="${words} suggestion">${sign}</button>`;
      fill(card, `<button type="button" class="rv-x" data-a="close" aria-label="Close">×</button>
        ${headHtml(it)}
        <p class="rv-place">${[esc(place[0] || ''), place[1]].filter(Boolean).join('. ')}</p>
        ${bodyHtml(it)}${onward()}
        <div class="rv-cf">${doHtml(it)}<span class="rv-step">${step('prev', -1, 'Previous', '‹')}${step('next', 1, 'Next', '›')}</span></div>`);
    }

    page.status = () => {
      ui.querySelector('[data-status]').innerHTML = statusHtml();
      ui.querySelector('.rv-bar').classList.toggle('is-loud', !ui.querySelector('.rv-status.is-calm'));
    };
    /* The card is only drawn again when it is the one that changed, so
       news from another tab leaves alone one that is being typed in. */
    page.changed = (n) => {
      drawMarks();
      drawBar();
      drawPanel();
      if (n === view.n) drawCard();
    };

    /* Open whatever fold the mark sits in, the way a reader would: the
       card's own control, the drawer, the More button. */
    function reveal(m) {
      for (let d = m.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
      const fold = '.cf-card, .cf-part';
      const f = m.closest('.cf-x')?.closest(fold);
      if (f && !f.classList.contains('is-open')) [...f.querySelectorAll('.cf-more')].find((b) => b.closest(fold) === f)?.click();
      const tl = m.closest('.tl-c');
      if (tl && m.closest('.tl-x') && !tl.classList.contains('is-open')) tl.querySelector('.tl-more')?.click();
      const party = m.closest('.party');
      if (party && m.closest('.party-x') && !party.classList.contains('is-open')) party.querySelector('.party-more')?.click();
      const row = m.closest('.cr-cast > li');
      if (row?.hidden && !document.querySelector('.cr.rv-rows')) { row.hidden = false; row.classList.add('rv-forced'); }
      const days = m.closest('.cr-days');
      if (days?.hidden) days.hidden = false;
    }

    /* Bring a mark into view and stay with it. Folds above it are often
       still opening when this starts, and each one pushes it further
       down, so for a few seconds it is held in place as the page grows. A
       reader who does anything in the meantime is left where they are. */
    let holding = null;
    function bring(el) {
      holding?.abort();
      const hold = holding = new AbortController();
      const to = (behavior) => el.scrollIntoView({ block: 'start', behavior });
      const far = Math.abs(el.getBoundingClientRect().top) > innerHeight * 3;
      to(still.matches || far ? 'instant' : 'smooth');
      let tall = document.body.offsetHeight;
      const grown = new ResizeObserver(() => {
        if (document.body.offsetHeight === tall) return;
        tall = document.body.offsetHeight;
        to('instant');
      });
      grown.observe(document.body);
      hold.signal.addEventListener('abort', () => grown.disconnect());
      setTimeout(() => hold.abort(), 5000);
    }
    for (const kind of ['wheel', 'touchmove', 'keydown', 'pointerdown']) {
      addEventListener(kind, () => holding?.abort(), { passive: true, capture: true });
    }

    function go(n, scroll = true) {
      const it = byN.get(n);
      if (!it) return;
      const marks = [...document.querySelectorAll(`.rv[data-rv="${n}"]`)].filter((m) => !m.closest('.cm'));   // not the copy in the moment panel
      for (const m of marks) reveal(m);
      show('card', n);
      say(`Suggestion ${n}, ${label(it) || meta.levels[it.level]}. ${it.where}`);
      const target = marks[0] || (it.dyn && document.querySelector(it.dyn.anchor));
      if (scroll && target) bring(target);
    }
    function step(dir) {
      const n = after(view.n, dir);
      if (n) go(n);
    }

    function openAll() {
      const all = document.querySelector('.cf-all');
      if (all && all.getAttribute('aria-expanded') !== 'true') all.click();
      const depth = document.getElementById('depth-all');
      if (depth && depth.getAttribute('aria-expanded') !== 'true') depth.click();
      for (const c of document.querySelectorAll('.tl-c:not(.is-open)')) c.querySelector('.tl-more')?.click();
      for (const p of document.querySelectorAll('.party:not(.is-open)')) p.querySelector('.party-more')?.click();
      document.querySelector('.cr')?.classList.add('rv-rows');
    }

    const BAR = {
      prev: () => step(-1),
      next: () => step(1),
      go: (b) => go(+b.dataset.n),
      list: () => (view.is === 'list' ? back() : show('list')),
      close: () => show('none'),
      keys: (b) => store.set(KEYS, b.checked),
      folds() { store.set(FOLDS, folds === 'open' ? 'shut' : 'open'); location.reload(); },
    };
    ui.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      if (BAR[b.dataset.a]) BAR[b.dataset.a](b);
      else if (ACT[b.dataset.a] && view.is === 'card') ACT[b.dataset.a](byN.get(view.n), card);
    });

    /* Caught on the way down, so a press on a mark inside a card opens the
       suggestion and does not also shut the card. Links, buttons and form
       fields inside a mark still do their job. */
    addEventListener('click', (e) => {
      const m = e.target.closest?.('.rv[data-rv]');
      if (!m || m.classList.contains('is-passed') || !byN.has(+m.dataset.rv)) return;
      const inner = e.target.closest('a, button, input, textarea, select, label, summary');
      if (inner && inner !== m && m.contains(inner)) return;
      e.preventDefault();
      e.stopPropagation();
      go(+m.dataset.rv, false);
    }, true);

    /* The letters press the buttons, so they do what the buttons would and
       nothing when there is no button. They can be turned off, at the foot
       of the list, for anyone whose voice or keyboard types them by
       accident. Escape goes to the glossary or the search first. */
    const PRESS = { j: '.rv-bar [data-a="next"]', k: '.rv-bar [data-a="prev"]', a: '.rv-card:not([hidden]) [data-a="approve"]',
      p: '.rv-card:not([hidden]) [data-a="pass"]', e: '.rv-card:not([hidden]) [data-a="edit"]' };
    addEventListener('keydown', (e) => {
      const inUi = ui.contains(e.target);
      if (e.key === 'Escape') {
        if (view.is === 'none' || document.querySelector('.gloss[open]') || (typing(e.target) && !inUi)) return;
        back();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || !store.get(KEYS, true)) return;
      if (typing(e.target) && !e.target.matches('[type="checkbox"]')) return;
      const b = PRESS[e.key.toLowerCase()] && ui.querySelector(PRESS[e.key.toLowerCase()]);
      if (!b || b.disabled) return;
      e.preventDefault();
      b.click();
    }, true);

    /* Words the page's own script writes, like the hint on a courtroom
       card, are marked as they appear. */
    const dyn = here.filter((it) => it.dyn);
    if (dyn.length) {
      new MutationObserver(() => {
        let any = false;
        for (const it of dyn) {
          for (const el of document.querySelectorAll(it.dyn.sel)) {
            if (el.querySelector('.rv') || !el.textContent.trim()) continue;
            const m = document.createElement('mark');
            m.className = `rv rv-${it.level}`;
            m.dataset.rv = it.n;
            m.textContent = el.textContent;
            el.replaceChildren(m);
            any = true;
          }
        }
        if (any) drawMarks();
      }).observe(document.body, { childList: true, subtree: true });
    }

    const fromHash = () => +(/^#rv-(\d+)$/.exec(location.hash)?.[1] || 0);
    addEventListener('hashchange', () => { const n = fromHash(); if (n) go(n); });

    if (folds === 'open') openAll();
    if (byN.has(fromHash())) go(fromHash());
    else show('none');
  }
})();
