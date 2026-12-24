/* The review: suggestions for a case's pages, to approve, reword or pass.

   Loaded by the review service only, never by the site. Two kinds of page
   use it. On a case's own page the marks are already drawn, and this opens
   the folds they sit in, makes each one open its suggestion, and adds the
   bar along the foot that steps through them. On the list it draws
   everything.

   window.RV (suggestions.js) is the suggestions as they stand against the
   live pages. window.RV_MINE, written into the page, is what has been
   decided so far. A decision is saved to the server a moment after it is
   made, and is kept in this browser until the server has it. */

(() => {
  'use strict';

  const RV = window.RV;
  const MINE = window.RV_MINE;
  if (!RV || !MINE) return;

  const { meta, items } = RV;
  const byN = new Map(items.map((it) => [it.n, it]));
  const onList = MINE.page === 'list';

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  const store = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem(key);
        return v === null ? fallback : JSON.parse(v);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(value));
      } catch { /* private window */ }
    },
  };
  const DIFF = 'cc-review:diff';
  const FOLDS = 'cc-review:folds';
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

  /* ── Where each suggestion stands ── */

  const picks = new Map(Object.entries(MINE.picks).map(([n, p]) => [+n, p]));

  /* Key's to decide: its words are on the page and not changed yet. */
  const open = (it) => it.status === 'open' || it.status === 'partial' || it.status === 'passed';
  /* Where one stands until Key says otherwise. */
  const start = (it) => (it.status === 'passed' ? 'passed' : 'waiting');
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

  /* ── Saving ──
     A change is in `unsent`, and in this browser's storage, until the
     server has it. Saving is always in one of these states, and saver() is
     the only thing that moves it on:

       idle      nothing to send
       due       something to send, once a moment passes with no more
       sending   on its way
       retry     it didn't arrive; to be sent again, less often each time
       out       signed out; kept here until the next sign-in */
  const unsent = new Map();
  let saving = 'idle';
  let timer = 0;
  let wait = 2000;
  let savedAt = '';

  function saver(to, ms = null) {
    clearTimeout(timer);
    saving = to;
    if (ms !== null) timer = setTimeout(() => send(), ms);
    page.status();
  }

  function decide(n, change) {
    const it = byN.get(n);
    if (!open(it)) return;
    const p = { state: standing(it), wording: wording(it), ...change };
    put(n, p);
    unsent.set(n, p);
    store.set(UNSENT + n, p);
    others?.postMessage({ case: meta.case, n, pick: p });
    if (saving !== 'sending' && saving !== 'out') saver('due', 600);
    page.changed(n);
  }

  async function send(leaving = false) {
    if (saving !== 'due' && saving !== 'retry') return;
    const batch = [...unsent];
    saver('sending');
    const r = await fetch(`${meta.base}/${meta.case}/picks`, {
      method: 'PUT',
      keepalive: leaving,
      headers: { 'Content-Type': 'application/json', 'X-Review-CSRF': MINE.csrf },
      body: JSON.stringify({ changes: batch.map(([n, p]) => ({ n, state: p.state, wording: p.wording })) }),
    }).catch(() => null);                             // offline, or the service is restarting
    if (r?.ok) {
      for (const [n, p] of batch) {
        if (unsent.get(n) !== p) continue;            // changed again since
        unsent.delete(n);
        store.set(UNSENT + n, null);
      }
      wait = 2000;
      savedAt = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      if (unsent.size) saver('due', 600);
      else saver('idle');
    } else if (r?.status === 401 || r?.status === 403) {
      saver('out');
    } else {
      saver('retry', wait);
      wait = Math.min(wait * 2, 60000);
    }
  }
  addEventListener('online', () => { if (saving === 'retry') send(); });
  addEventListener('pagehide', () => send(true));
  document.addEventListener('visibilitychange', () => { if (document.hidden) send(true); });

  /* Another tab has decided something. It does the saving. */
  const others = 'BroadcastChannel' in window ? new BroadcastChannel('cc-review') : null;
  others?.addEventListener('message', ({ data }) => {
    if (data.case !== meta.case || !byN.has(data.n)) return;
    put(data.n, data.pick);
    page.changed(data.n);
  });

  function statusHtml() {
    if (saving === 'out') {
      return `<span class="rv-status is-bad">Signed out. Your last changes are kept in this browser. <a href="${esc(meta.room)}">Sign in again</a></span>`;
    }
    const text = { idle: savedAt ? `Saved ${savedAt}` : 'All saved', retry: 'Not saved yet, trying again' }[saving] || 'Saving…';
    return `<span class="rv-status${saving === 'idle' ? ' is-calm' : ''}">${text}</span>`;
  }

  /* ── Editing ──
     A suggestion is being edited for as long as it has a draft, and not
     otherwise. The draft is kept as it is typed, so stepping on, closing
     the card or losing the page never loses the words. */
  const drafts = new Map(kept(DRAFT).filter(([n]) => open(byN.get(n)) || store.set(DRAFT + n, null)));
  function draft(n, text) {
    if (text === null) drafts.delete(n);
    else drafts.set(n, text);
    store.set(DRAFT + n, text);
  }

  /* ── Now and Try ── */

  /* The same word diff marks.py uses, for wording typed on the page: runs
     of plain space between two changes count as part of the change. */
  const WORD = /\s+|[\w’'§.-]+|[^\w\s]/g;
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
        <div>${drafts.has(it.n) ? editorHtml(it) : `<h5>${own ? 'Your version' : kind}</h5><p class="rv-t">${next}</p>
          <div class="rv-ed">
            <button type="button" data-a="edit">${own ? 'Edit again' : 'Edit'}</button>
            ${own ? '<button type="button" data-a="revert">Go back to Claude’s version</button>' : ''}
          </div>
          ${own ? `<details class="rv-orig"><summary>Claude’s version</summary><p>${esc(it.try)}</p></details>` : ''}`}
        </div>
      </div>${why}`;
  }

  /* Approve and Pass, each pressed or not. Pressing a pressed one undoes it. */
  function doHtml(it) {
    if (!open(it) || drafts.has(it.n)) return '';
    const s = standing(it);
    const button = (a, cls, on, name, done) => `<button type="button" class="${cls}" data-a="${a}" aria-pressed="${on}">${on ? done : name}</button>`;
    return `<div class="rv-do">${button('approve', 'rv-yes', s === 'approved', 'Approve', 'Approved')}
        ${button('pass', 'rv-no', s === 'passed', 'Pass', 'Passed')}</div>`;
  }

  function editorHtml(it) {
    const text = drafts.get(it.n);
    const rows = Math.min(14, Math.max(4, Math.ceil(text.length / 52) + text.split('\n').length));
    return `<h5>Your version</h5>
      <textarea class="rv-ta" rows="${rows}" maxlength="8000" aria-label="Your version of suggestion ${it.n}">${esc(text)}</textarea>
      <div class="rv-ed">
        <button type="button" class="rv-go" data-a="save">Approve this wording</button>
        <button type="button" data-a="cancel">Cancel</button>
      </div>`;
  }

  /* Draw a box again with the keyboard left where it was in it. */
  function fill(box, html) {
    const on = box.contains(document.activeElement) ? document.activeElement.dataset.a : null;
    box.innerHTML = html;
    if (on) box.querySelector(`[data-a="${on}"]:not(:disabled)`)?.focus({ preventScroll: true });
  }

  /* What the buttons in a suggestion do. `box` is the element it is in. */
  function act(name, it, box) {
    const s = standing(it);
    if (name === 'approve') decide(it.n, { state: s === 'approved' ? 'waiting' : 'approved' });
    else if (name === 'pass') decide(it.n, { state: s === 'passed' ? 'waiting' : 'passed' });
    else if (name === 'revert') decide(it.n, { wording: null });
    else if (name === 'edit') {
      draft(it.n, version(it));
      page.changed(it.n);
      const ta = box.querySelector('.rv-ta');
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    } else if (name === 'save') {
      const text = drafts.get(it.n).replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim();
      draft(it.n, null);
      decide(it.n, { state: 'approved', wording: text && text !== it.try ? text : null });
      box.querySelector('[data-a="approve"]')?.focus({ preventScroll: true });
    } else if (name === 'cancel') {
      draft(it.n, null);
      page.changed(it.n);
      box.querySelector('[data-a="edit"]')?.focus({ preventScroll: true });
    }
  }
  document.addEventListener('input', (e) => {
    const box = e.target.matches?.('.rv-ta') && e.target.closest('[data-n]');
    if (box) draft(+box.dataset.n, e.target.value);
  });

  /* The approvals as a message, for when Claude can't read the server. */
  const COPY = 'Copy approved as text';
  async function copyApproved(button) {
    const list = items.filter((it) => standing(it) === 'approved');
    const own = list.filter(wording);
    let text = `Please make these ${meta.title} changes: ${list.map((it) => it.n).join(', ')}.`;
    if (own.length) text += '\n\nUse my wording for these:\n' + own.map((it) => `\n#${it.n}:\n${wording(it)}`).join('\n');
    let done = 'Copied';
    if (!list.length) done = 'Nothing approved yet';
    else try { await navigator.clipboard.writeText(text); } catch { done = 'Could not copy'; }
    button.textContent = done;
    setTimeout(() => { button.textContent = COPY; }, 1500);
  }

  const setDiff = (on) => {
    store.set(DIFF, on);
    document.body.classList.toggle('rv-plain', !on);
  };
  setDiff(store.get(DIFF, true));

  if (onList) listPage();
  else if (meta.pages[MINE.page]) casePage(MINE.page);

  /* Changes from a visit that ended before the server had them. */
  for (const [n, p] of kept(UNSENT)) { unsent.set(n, p); put(n, p); page.changed(n); }
  if (unsent.size) saver('due', 600);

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
    const show = { state: 'waiting', sec: '', level: '' };

    body.innerHTML = `
      ${meta.cases.length > 1 ? `<p class="rvx-cases">${meta.cases.map((c) => (c.slug === meta.case
        ? `<b>${esc(c.title)}</b>` : `<a href="${esc(meta.base)}/${esc(c.slug)}/list/">${esc(c.title)}</a>`)).join(' · ')}</p>` : ''}
      <section class="rvx-doors" aria-label="The pages, with the suggestions on them">${Object.entries(meta.pages)
        .map(([k, p]) => `<a href="${esc(p.url)}"><b>${esc(p.label)}</b> <span data-door="${k}"></span></a>`).join('')}</section>
      <details class="rvx-more"><summary>What keeps coming up</summary>
        <ul class="rvx-pats">${meta.patterns.map(([tag, title, text]) => `<li><h3>${esc(title)}</h3><p>${esc(text)}</p>
          <p class="rvx-nums">${nums(items.filter((it) => it.tags.includes(tag)))}</p></li>`).join('')}</ul></details>
      ${checks.length ? `<details class="rvx-more"><summary>Check these against the filings before approving them</summary>
        <ul class="rvx-checks">${checks.map((it) => `<li><a href="#s${it.n}">${it.n}</a> ${esc(it.where)}</li>`).join('')}</ul></details>` : ''}
      <div class="rvx-bar" role="toolbar" aria-label="Which suggestions to show">
        <div class="rvx-states">${STATES.map(([k, name]) => `<button type="button" data-state="${k}">${name} <span></span></button>`).join('')}</div>
        <div class="rvx-tools">
          <label>Page <select data-f="sec"><option value="">All pages</option>${Object.entries(meta.sections)
            .map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
          <label>Level <select data-f="level"><option value="">All levels</option>${Object.entries(meta.levels)
            .map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
          <label><input type="checkbox" data-f="diff" ${store.get(DIFF, true) ? 'checked' : ''}> Show changes</label>
          <button type="button" data-a="copy">${COPY}</button>
          <span data-rvx="status" aria-live="polite"></span>
        </div>
      </div>
      <div class="rvx-items"></div>
      <p class="rvx-none" hidden>Nothing here.</p>
      <p class="rvx-out"><button type="button" data-a="signout">Sign out</button></p>`;

    const list = body.querySelector('.rvx-items');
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

    const shown = (it) => (!show.state || standing(it) === show.state)
      && (!show.sec || it.sec === show.sec) && (!show.level || it.level === show.level);

    /* `keep` holds the ones just decided where they are, so the list does
       not jump under the pointer. They go at the next change of filter. */
    const keep = new Set();
    function filter() {
      let any = false;
      for (const it of items) {
        const on = shown(it) || keep.has(it.n);
        boxes.get(it.n).hidden = !on;
        any ||= on;
      }
      for (const part of list.children) part.hidden = !part.querySelector('.rvx-item:not([hidden])');
      body.querySelector('.rvx-none').hidden = any;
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
        const n = k ? count(k) : items.length;
        b.lastElementChild.textContent = n;
        b.hidden = k === 'moved' && !n;
        b.setAttribute('aria-pressed', show.state === k);
      }
    }

    page.status = () => { body.querySelector('[data-rvx="status"]').innerHTML = statusHtml(); };
    page.changed = (n) => { paint(byN.get(n)); tally(); filter(); };

    body.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.state !== undefined) { show.state = b.dataset.state; keep.clear(); tally(); filter(); return; }
      if (b.dataset.a === 'copy') { copyApproved(b); return; }
      if (b.dataset.a === 'signout') { signOut(); return; }
      const box = b.closest('.rvx-item');
      if (!box) return;
      keep.add(+box.dataset.n);
      act(b.dataset.a, byN.get(+box.dataset.n), box);
    });
    body.addEventListener('change', (e) => {
      const f = e.target.dataset.f;
      if (f === 'diff') setDiff(e.target.checked);
      else if (f) { show[f] = e.target.value; keep.clear(); filter(); }
    });

    /* A link to one suggestion shows it, whatever the filters say. */
    function toHash() {
      const n = +(/^#s(\d+)$/.exec(location.hash)?.[1] || 0);
      if (!byN.has(n)) return;
      if (!shown(byN.get(n))) keep.add(n);
      filter();
      boxes.get(n).scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    addEventListener('hashchange', toHash);
    for (const it of items) paint(it);
    tally();
    filter();
    page.status();
    toHash();
  }

  async function signOut() {
    await send();
    try { await fetch(`${meta.base}/logout`, { method: 'POST' }); } catch { /* the cookie goes with the browser */ }
    location.href = meta.room;
  }

  /* ═══════════════════════════════════════════════
     A case's own page, with the marks on it
     ═══════════════════════════════════════════════ */
  function casePage(name) {
    const here = items.filter((it) => it.pages.includes(name) && open(it));
    const folds = store.get(FOLDS, 'open');
    let current = 0;                // the suggestion the card shows; the card is shut at 0

    /* Stepping goes down the page, so the order is the marks' own. What a
       page's script draws later has no mark yet and comes last. */
    const drawn = [...new Set([...document.querySelectorAll('.rv[data-rv]')].map((m) => +m.dataset.rv))];
    const order = [...drawn, ...here.map((it) => it.n).filter((n) => !drawn.includes(n))];
    const waiting = () => order.filter((n) => standing(byN.get(n)) === 'waiting');
    function after(n, dir) {
      const at = order.indexOf(n);
      const rest = dir > 0 ? order.slice(at + 1) : order.slice(0, Math.max(at, 0)).reverse();
      return rest.find((m) => standing(byN.get(m)) === 'waiting');
    }

    const ui = document.createElement('div');
    ui.className = 'rv-ui';
    ui.innerHTML = `
      <div class="rv-bar" role="toolbar" aria-label="Suggestions on this page">
        <button type="button" data-a="prev" aria-label="Previous suggestion">‹</button>
        <button type="button" class="rv-pos" data-a="panel"></button>
        <button type="button" data-a="next" aria-label="Next suggestion">›</button>
        <button type="button" class="rv-wide" data-a="folds">${folds === 'open' ? 'Folds open' : 'Folds as readers see them'}</button>
        <a href="${esc(meta.list)}">All suggestions</a>
        <span class="rv-wide" data-status aria-live="polite"></span>
      </div>
      <section class="rv-card" hidden aria-live="polite"></section>
      <section class="rv-list" hidden></section>`;
    document.body.append(ui);
    const card = ui.querySelector('.rv-card');
    const panel = ui.querySelector('.rv-list');

    const marksOf = (n) => [...document.querySelectorAll(`.rv[data-rv="${n}"]`)].filter((m) => !m.closest('.rv-ui, .cm'));

    function drawPanel() {
      const rows = order.map((n) => byN.get(n)).filter((it) => it.pages.includes(name));
      panel.innerHTML = '<h5>On this page</h5>' + (rows.length ? rows.map((it) => {
        const s = standing(it);
        return `<button type="button" data-a="go" data-n="${it.n}" class="${it.n === current ? 'is-on' : ''} is-${s}">
          <span class="rv-num rv-${s === 'waiting' ? it.level : s}">${it.n}</span>
          <span class="rv-lw">${esc(it.where)}${s === 'waiting' ? '' : ` · ${esc(LABEL[s].toLowerCase())}`}</span>
          <span class="rv-lt">${esc(version(it).split('\n')[0])}</span>
        </button>`;
      }).join('') : '<p class="rv-why">Nothing left to decide on this page.</p>');
    }

    function drawCard() {
      card.hidden = !current;
      if (!current) return;
      const it = byN.get(current);
      const also = it.pages.filter((p) => p !== name);
      card.dataset.n = current;
      const step = (a, dir, sign) => `<button type="button" data-a="${a}" ${after(current, dir) ? '' : 'disabled'} aria-label="${sign === '‹' ? 'Previous' : 'Next'} suggestion">${sign}</button>`;
      fill(card, `<button type="button" class="rv-x" data-a="close" aria-label="Close">×</button>
        ${headHtml(it)}
        <p class="rv-place">${esc(it.place || '')}${also.length ? `. ${it.pages.includes(name) ? 'Also on' : 'This belongs to'} the ${pageLinks(it, also)}` : ''}</p>
        ${bodyHtml(it)}
        <div class="rv-cf">${doHtml(it)}<span class="rv-step">${step('prev', -1, '‹')}${step('next', 1, '›')}</span></div>`);
    }

    function drawMark(m) {
      const s = standing(byN.get(+m.dataset.rv));
      m.classList.toggle('is-approved', s === 'approved');
      m.classList.toggle('is-passed', s === 'passed');
      m.classList.toggle('is-on', +m.dataset.rv === current);
    }

    function draw() {
      for (const m of document.querySelectorAll('.rv[data-rv]')) if (!m.closest('.rv-ui')) drawMark(m);
      ui.querySelector('.rv-pos').textContent = current ? `#${current}` : `${waiting().length} waiting here`;
      if (!panel.hidden) drawPanel();
      drawCard();
    }

    page.status = () => {
      ui.querySelector('[data-status]').innerHTML = statusHtml();
      ui.querySelector('.rv-bar').classList.toggle('is-out', saving === 'out');
    };
    /* A change from another tab leaves alone a card that is being typed in. */
    page.changed = (n) => {
      if (n !== current && document.activeElement?.matches('.rv-card .rv-ta')) return;
      draw();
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
       reader who scrolls in the meantime is left where they are. */
    let coming = 0;
    function bring(el) {
      const id = ++coming;
      const put = (behavior) => el.scrollIntoView({ block: 'start', behavior });
      const far = Math.abs(el.getBoundingClientRect().top) > innerHeight * 3;
      put(still.matches || far ? 'instant' : 'smooth');
      let tall = document.body.offsetHeight;
      const grown = new ResizeObserver(() => {
        if (id !== coming) { grown.disconnect(); return; }
        if (document.body.offsetHeight === tall) return;
        tall = document.body.offsetHeight;
        put('instant');
      });
      grown.observe(document.body);
      setTimeout(() => grown.disconnect(), 5000);
    }
    for (const kind of ['wheel', 'touchmove', 'keydown', 'pointerdown']) addEventListener(kind, () => { coming++; }, { passive: true });

    function go(n, scroll = true) {
      const it = byN.get(n);
      if (!it) return;
      current = n;
      const marks = marksOf(n);
      for (const m of marks) reveal(m);
      draw();
      card.scrollTop = 0;
      const target = marks[0] || (it.dyn && document.querySelector(it.dyn.anchor));
      if (scroll && target) bring(target);
      try { history.replaceState(null, '', `#rv-${n}`); } catch { /* sandboxed */ }
    }

    function step(dir) {
      const left = waiting();
      const n = current ? after(current, dir) : dir > 0 ? left[0] : left[left.length - 1];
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

    function onUi(e) {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      const a = b.dataset.a;
      if (a === 'prev') step(-1);
      else if (a === 'next') step(1);
      else if (a === 'go') { panel.hidden = true; go(+b.dataset.n); }
      else if (a === 'panel') { panel.hidden = !panel.hidden; if (!panel.hidden) drawPanel(); }
      else if (a === 'folds') { store.set(FOLDS, folds === 'open' ? 'shut' : 'open'); location.reload(); }
      else if (a === 'close') shut();
      else if (current) act(a, byN.get(current), card);
    }

    function shut() {
      current = 0;
      draw();
    }

    /* Caught on the way down, so a press on a mark inside a card opens the
       suggestion and does not also shut the card. Links, buttons and form
       fields inside a mark still do their job. */
    addEventListener('click', (e) => {
      if (e.target.closest?.('.rv-ui')) { onUi(e); return; }
      const m = e.target.closest?.('.rv[data-rv]');
      if (!m || m.classList.contains('is-passed')) return;
      if (e.target !== m && e.target.closest('a, button, input, textarea, select, label, summary')) return;
      e.preventDefault();
      e.stopPropagation();
      go(+m.dataset.rv, false);
    }, true);

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!panel.hidden) panel.hidden = true;
      else if (current) shut();             // a draft is kept, and is there when it is opened again
    });

    /* Words the page's own script writes, like the hint on a courtroom
       card, are marked as they appear. */
    const dyn = here.filter((it) => it.dyn);
    if (dyn.length) {
      new MutationObserver(() => {
        for (const it of dyn) {
          for (const el of document.querySelectorAll(it.dyn.sel)) {
            if (el.querySelector('.rv') || !el.textContent.trim()) continue;
            const m = document.createElement('mark');
            m.className = `rv rv-${it.level}`;
            m.dataset.rv = it.n;
            m.textContent = el.textContent;
            el.textContent = '';
            el.append(m);
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    }

    const fromHash = () => +(/^#rv-(\d+)$/.exec(location.hash)?.[1] || 0);
    addEventListener('hashchange', () => { const n = fromHash(); if (n) go(n); });

    if (folds === 'open') openAll();
    draw();
    page.status();
    const first = fromHash();
    if (first) setTimeout(() => go(first), 150);
  }
})();
