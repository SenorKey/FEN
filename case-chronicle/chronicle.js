/* chronicle.js
   Shared by the Case Chronicle hub and every case page under it.
   Nothing here names a case: each block bails out quietly when the
   markup it enhances is absent, so a page that has no ledger, no
   exhibit wash or no corrections form simply does without.

   Every block is an enhancement. A control that only a script can work
   ships hidden or disabled and is brought out by the block that works
   it, so a reader with no JavaScript never meets a dead one. */

'use strict';

/* ── arriving somewhere on the page ──
   Shared by the two things that take a reader to another place and mark
   it once they are there: the chronology's bookmark and the jump links.

   landing() is how far down the page has to be scrolled for an element
   to stand where a link to it would put it. onArrival() runs something
   once the page has stopped moving, on its way to that point: a long way
   takes a couple of seconds. Quiet is judged from the scroll events
   themselves rather than scrollend, which not every browser sends.
   Whether the page has anywhere to go is worked out first (it may
   already be there, or the place may be too near the end to come up any
   further), and if not it runs at once, because a browser can take a
   moment to start a smooth scroll and a wait for the first one would
   only be a guess. */

function landing(el) {
  const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
  return scrollY + el.getBoundingClientRect().top - margin;
}

function onArrival(top, then) {
  const root = document.documentElement;
  const goal = Math.min(Math.max(top, 0), root.scrollHeight - root.clientHeight);
  if (Math.abs(goal - scrollY) < 2) { then(); return; }

  let quiet = 0;
  const last = setTimeout(done, 4000);

  function moved() {
    clearTimeout(quiet);
    quiet = setTimeout(done, 160);
  }

  function done() {
    clearTimeout(quiet);
    clearTimeout(last);
    window.removeEventListener('scroll', moved);
    then();
  }

  window.addEventListener('scroll', moved, { passive: true });
}

/* ── the ledger: every layer at once ──
   One control: open or collapse every depth in the ledger at once.

   Pure enhancement. The drawers are <details>, so they already work
   individually with no script and no pointer. The button stays hidden
   until this file runs, so a reader without JS never sees a dead control. */

(() => {
  const btn = document.getElementById('depth-all');
  const ledger = document.getElementById('ledger');
  if (!btn || !ledger) return;

  const drawers = [...ledger.querySelectorAll('details.drawer')];
  if (!drawers.length) return;

  const label = btn.querySelector('.da-l');
  const OPEN = 'Open every layer';
  const SHUT = 'Collapse everything';

  const allOpen = () => drawers.every((drawer) => drawer.open);

  function sync() {
    const open = allOpen();
    btn.setAttribute('aria-expanded', open);
    btn.classList.toggle('is-open', open);
    label.textContent = open ? SHUT : OPEN;
  }

  btn.addEventListener('click', () => {
    const open = !allOpen();
    for (const drawer of drawers) drawer.open = open;
    sync();
  });

  /* Keep the button honest when drawers are opened one at a time. A
     toggle does not bubble, but it can be heard on its way down, so one
     listener on the ledger hears every drawer in it. */
  ledger.addEventListener('toggle', sync, true);

  btn.hidden = false;
  sync();
})();

/* ── case flow: every card shut to its text ──
   The map is there to be taken in at a glance, so each card is shut to
   its text and opens for the rest, the line over it that says what it
   is and, under it, how it stands and the explanation: from its own
   control, or from a press anywhere on the card that is not on a link
   or a button and is not the end of a text selection. One more control
   opens or shuts them all, and is the ledger's button under another
   label.

   A card with nothing under its text has no control of its own. It
   still has its line to show, so it follows the control that opens
   every card.

   A question that is answered by others holds them inside its own
   card, as parts, and each part opens and shuts like a card. So a
   card's control is the one with no part between it and the card, and
   a press inside a part is the part's and not the card's.

   The rest of every card ships open and the controls ship hidden, so a
   reader with no JavaScript has the whole map written out and no dead
   buttons. This shuts the cards, then arms the transition after a forced
   reflow so the first close is instant. A reflow rather than
   requestAnimationFrame, which is paused in a background tab. */

(() => {
  const flow = document.querySelector('.cf');
  if (!flow) return;

  const FOLD = '.cf-card, .cf-part';

  /* Every card and part, with its own control where it has one. Whether
     it is open is kept in one place, its is-open class, and set() is the
     only thing that changes it. */
  const items = [...flow.querySelectorAll(FOLD)].map((card) => ({
    card,
    btn: [...card.querySelectorAll('.cf-more')].find((b) => b.closest(FOLD) === card) ?? null,
  }));
  const wired = items.filter((item) => item.btn);
  if (!wired.length) return;

  const all = flow.querySelector('.cf-all');
  const label = all?.querySelector('.da-l');
  const OPEN = 'Open every card';
  const SHUT = 'Shut every card';

  const isOpen = (item) => item.card.classList.contains('is-open');

  function set(item, open) {
    item.card.classList.toggle('is-open', open);
    item.btn?.setAttribute('aria-expanded', open);
  }

  /* Keeps the button honest when cards are opened one at a time. A card
     with no control only follows the button, so it is not counted. */
  function sync() {
    if (!all) return;
    const open = wired.every(isOpen);
    all.setAttribute('aria-expanded', open);
    all.classList.toggle('is-open', open);
    label.textContent = open ? SHUT : OPEN;
  }

  for (const item of wired) {
    const { card, btn } = item;
    btn.hidden = false;

    const toggle = () => {
      set(item, !isOpen(item));
      sync();
    };

    /* The control is inside the card, so its own press would otherwise
       be heard twice and leave the card as it was. */
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggle();
    });

    card.addEventListener('click', (e) => {
      if (e.target.closest?.('a, button')) return;
      if (e.target.closest?.(FOLD) !== card) return;
      if (window.getSelection()?.toString()) return;
      toggle();
    });
  }

  if (all) {
    all.addEventListener('click', () => {
      const open = !wired.every(isOpen);
      for (const item of items) set(item, open);
      sync();
    });
    all.hidden = false;
  }

  flow.classList.add('js-collapse');
  void flow.offsetHeight;
  flow.classList.add('js-anim');
  sync();
})();

/* ── case flow: the ways out of a question answered by others ──
   A question that is answered by others holds them as parts, with an
   "and" or an "or" between them. Its ways out to a lane are drawn from
   the parts, so the lines say the logic the words over the parts do.

   Where every part has to say the same for the answer to follow (a yes
   when they are joined by "and", a no when by "or"), a line leaves each
   part and the lines run together into the answer, which is drawn as a
   gate: flat where they come in and round where the one line goes on
   from it, the way an AND gate is drawn. Where any one part is enough
   (a yes joined by "or", a no joined by "and") each part has a line of
   its own, with the answer on each, and each comes down to the ending
   on its own. The ending moves down its lane to stand under the lines.

   Which it is comes from two labels in the markup, never from the words
   a reader sees, so those can be put any way: data-logic="and" or "or"
   on the box of parts, and data-answer="yes" or "no" on each answer
   that leads to an ending beside the card. A way missing either keeps
   its plain line, and the console says so.

   These lines depend on where the parts happen to be, which changes as
   cards open, so they are measured and drawn here, onto an SVG in the
   way. The stylesheet only shows them where the lanes stand beside the
   card, and only on screen. With no JavaScript, in one column and on
   paper the way keeps the line it has without this: out of the side of
   the card, with its one answer. */

(() => {
  const flow = document.querySelector('.cf');
  const map = flow?.querySelector('.cf-flow');
  if (!map || !('ResizeObserver' in window)) return;

  /* The stylesheet's own measures, so the lines meet the card and the
     ending where it puts them. All in px; if one is not, nothing is
     drawn and the ways keep the plain line. */
  const css = getComputedStyle(map);
  const px = (name) => {
    const v = css.getPropertyValue(name).trim();
    return /^-?[\d.]+px$/.test(v) ? parseFloat(v) : NaN;
  };
  const R = px('--cf-r');                         /* a turn */
  const CLEAR = px('--cf-clear');                 /* an answer off what it leaves */
  const DROP = px('--cf-fall') - px('--cf-tap');  /* from a line to the head of the ending under it */
  const BACK = px('--cf-gap');                    /* from the card's edge to the back of a gate */
  const LANE = 26;    /* between separate lines where they come down a lane: only here */
  if (![R, CLEAR, DROP, BACK].every(Number.isFinite)) return;

  const jobs = [];

  for (const step of flow.querySelectorAll('.cf-step')) {
    const card = step.querySelector(':scope > .cf-card');
    const box = card?.querySelector(':scope > .cf-parts');
    if (!box) continue;

    const parts = [...box.querySelectorAll(':scope > .cf-part')];
    if (parts.length < 2) continue;
    const { logic } = box.dataset;

    for (const way of step.querySelectorAll(':scope > :is(.cf-way-l, .cf-way-r)')) {
      const ans = way.querySelector(':scope > .cf-ans');
      if (!ans || !way.querySelector(':scope > .cf-card')) continue;

      const { answer } = ans.dataset;
      if (!['and', 'or'].includes(logic) || !['yes', 'no'].includes(answer)) {
        console.warn('Case flow: this answer needs data-answer="yes" or "no", and its question\'s .cf-parts data-logic="and" or "or". Drawing the plain line.', ans);
        continue;
      }

      /* A yes joined by "and" and a no joined by "or" both need every
         part to say it. */
      const merge = (logic === 'and') !== (answer === 'no');

      const caps = [ans];
      if (merge) ans.classList.add('cf-ans-gate');
      else {
        for (let k = 1; k < parts.length; k++) {
          const cap = ans.cloneNode(true);
          cap.classList.add('cf-ans-x');
          cap.setAttribute('aria-hidden', 'true');
          caps[k - 1].after(cap);
          caps.push(cap);
        }
      }

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'cf-logic');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      way.prepend(svg);
      way.classList.add('has-logic');
      /* How much of the lane the lines need beside the answer, so the
         stylesheet can wrap one too long to leave it. */
      if (!merge) way.style.setProperty('--cf-spread', `${LANE * (parts.length - 1)}px`);

      jobs.push({ card, parts, way, caps, svg, merge, left: way.classList.contains('cf-way-l'), last: '' });
    }
  }

  if (!jobs.length) return;

  /* A line through axis-aligned points, every corner rounded as far as
     the stretches either side of it allow. */
  function wire(pts) {
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const [px, py] = pts[i - 1];
      const [x, y] = pts[i];
      const [nx, ny] = pts[i + 1];
      const inLen = Math.abs(x - px) + Math.abs(y - py);
      const outLen = Math.abs(nx - x) + Math.abs(ny - y);
      if (!inLen || !outLen) continue;
      const r = Math.min(R, i === 1 ? inLen : inLen / 2, i === pts.length - 2 ? outLen : outLen / 2);
      const ix = Math.sign(x - px), iy = Math.sign(y - py);
      const ox = Math.sign(nx - x), oy = Math.sign(ny - y);
      const sweep = ix * oy - iy * ox > 0 ? 1 : 0;
      d += ` L${x - ix * r} ${y - iy * r} A${r} ${r} 0 0 ${sweep} ${x + ox * r} ${y + oy * r}`;
    }
    const [lx, ly] = pts[pts.length - 1];
    return `${d} L${lx} ${ly}`;
  }

  /* The arrow on the head of an ending, as the stylesheet draws it, and
     the line stopping short of the head by the arrow's length, as the
     stylesheet's does. */
  const SHORT = 9;
  const tip = (u, head) => `<path class="cf-tip" d="M${u - 6.5} ${head - 13}H${u + 6.5}L${u} ${head - 4}Z"/>`;

  /* Where everything is, in the way's own frame. Across the lane u runs
     out from the card's edge, so one drawing serves either side. */
  function measure(job) {
    const o = job.way.getBoundingClientRect();
    const c = job.card.getBoundingClientRect();
    if (job.left ? o.right > c.left : o.left < c.right) return null;

    const p = job.parts[0].getBoundingClientRect();
    return {
      edge: job.left ? c.left - o.left : c.right - o.left,
      inset: job.left ? p.left - c.left : c.right - p.right,
      mid: job.left ? c.left - o.left - o.width / 2 : o.width / 2 - (c.right - o.left),
      ys: job.parts.map((part) => {
        const r = (part.querySelector(':scope > .cf-h') ?? part).getBoundingClientRect();
        return Math.round(r.top + r.height / 2 - o.top);
      }),
      caps: job.caps.map((cap) => cap.offsetWidth),
    };
  }

  function draw(job, m) {
    const n = m.ys.length;
    const from = -m.inset;
    const at = [];
    let svg = '';
    let head;
    let gate = '';
    let top = Math.min(...m.ys);

    if (job.merge) {
      /* The answer is the gate: flat at the back, where the lines come
         into it, a slot to each, and round at the front, where the one
         line goes on, as an AND gate is drawn. Lines that come down take
         the column further out the higher they start, and lines that
         come up the same from below, so none crosses another. */
      const s = n > 2 ? 6 : 8;
      const g = Math.round((m.ys[0] + m.ys[n - 1]) / 2);
      const slots = m.ys.map((_, k) => g + (k - (n - 1) / 2) * s);
      const depth = [];
      for (let k = 0, i = 0; k < n; k++) if (slots[k] > m.ys[k]) depth[k] = i++;
      for (let k = n - 1, i = 0; k >= 0; k--) if (slots[k] < m.ys[k]) depth[k] = i++;

      m.ys.forEach((y, k) => {
        const col = BACK - R - s * (depth[k] ?? 0);
        const pts = y === slots[k]
          ? [[from, y], [BACK + 1, y]]
          : [[from, y], [col, y], [col, slots[k]], [BACK + 1, slots[k]]];
        svg += `<path class="cf-wire" d="${wire(pts)}"/>`;
      });

      const front = BACK + m.caps[0];
      const turn = Math.round(Math.max(m.mid, front + 4 + R));
      head = g + DROP;
      svg += `<path class="cf-wire" d="${wire([[front - 1, g], [turn, g], [turn, head - SHORT]])}"/>`;
      svg += tip(turn, head);
      at.push([BACK, g]);
      top = Math.min(top, g - 16);

      /* Deep enough at the back to take every line, with room over and
         under the outer ones. */
      gate = `${s * (n - 1) + 12}px`;
    } else {
      /* Each line out to a column of its own and down, the highest
         furthest out, so the ones under it end before they reach it. */
      head = Math.max(...m.ys) + DROP;
      const room = CLEAR + Math.max(...m.caps) + 4 + R;
      const first = Math.round(Math.max(m.mid + (LANE * (n - 1)) / 2, room + LANE * (n - 1)));

      m.ys.forEach((y, k) => {
        const col = first - LANE * k;
        svg += `<path class="cf-wire" d="${wire([[from, y], [col, y], [col, head - SHORT]])}"/>`;
        svg += tip(col, head);
        at.push([CLEAR, y]);
      });
    }

    top -= 4;
    const flip = job.left ? ' scale(-1 1)' : '';
    const html = `<g transform="translate(${m.edge} ${-top})${flip}">${svg}</g>`;
    /* Everything above only works it out; from here it is written, and
       only if it has changed since the last time. */
    const key = `${html}|${top}|${head}`;
    if (key === job.last) return;
    job.last = key;

    job.svg.style.top = `${top}px`;
    job.svg.style.height = `${head - top}px`;
    job.svg.innerHTML = html;
    job.way.style.setProperty('--cf-drop', `${head}px`);
    if (gate) job.caps[0].style.setProperty('--cf-gate-h', gate);
    job.caps.forEach((cap, k) => {
      cap.style.setProperty('--cf-x', `${at[k][0]}px`);
      cap.style.setProperty('--cf-y', `${at[k][1]}px`);
    });
  }

  /* Everything is read before anything is written, so a page of these
     costs one layout and not one for every way. */
  function update() {
    const read = jobs.map(measure);
    jobs.forEach((job, i) => read[i] && draw(job, read[i]));
  }

  /* A card changes size as it, or a part in it, opens and shuts, frame
     by frame while it moves, and when the window does; an answer when
     its face arrives. Writing moves only the endings, which nothing
     here watches.

     Moving an ending can change the length of the page, inside this
     callback. The exhibit wash watches the body for that, so it hears
     of it a frame later, and the browser says so with an error event,
     "ResizeObserver loop completed with undelivered notifications".
     That is a notice and not a fault: nothing is lost, nothing shows,
     and the console stays quiet. Doing the writing a frame later
     instead would leave the lines a frame behind the cards. */
  const watch = new ResizeObserver(update);
  for (const job of jobs) {
    watch.observe(job.card);
    for (const cap of job.caps) watch.observe(cap);
  }

  update();
})();

/* ── the two sides: each card shut to its name ──
   A side's card says who it is and what they are in a line, and opens
   for the rest: from its own control, or from a press anywhere on the
   card that is not on a link or a button and is not the end of a text
   selection. The same bargain as the flow's cards. The cards are in the
   masthead on the case page and beside the first entry on the
   chronology's, so each carries its own state rather than taking it
   from whatever it stands in.

   The rest ships open and the control ships hidden, so a reader with no
   JavaScript has both cards written out and no dead button. */

(() => {
  const wired = [];

  for (const card of document.querySelectorAll('.party')) {
    const btn = card.querySelector('.party-more');
    const region = card.querySelector('.party-x');
    if (!btn || !region) continue;

    const label = btn.querySelector('.party-more-l');

    const set = (open) => {
      card.classList.toggle('is-open', open);
      btn.setAttribute('aria-expanded', open);
      label.textContent = open ? 'Less' : 'More';
    };
    const toggle = () => set(!card.classList.contains('is-open'));

    btn.hidden = false;
    set(false);
    card.classList.add('js-collapse');
    wired.push(card);

    /* The control is inside the card, so its own press would otherwise
       be heard twice and leave the card as it was. */
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggle();
    });

    card.addEventListener('click', (e) => {
      if (e.target.closest?.('a, button')) return;
      if (window.getSelection()?.toString()) return;
      toggle();
    });
  }

  if (!wired.length) return;

  /* Armed after a forced reflow, so the first close is instant. */
  void document.body.offsetHeight;
  for (const card of wired) card.classList.add('js-anim');
})();

/* ── the two sides, kept in view ──
   On the chronology the two cards stand beside the first entry and are
   soon gone, while the case runs on for a hundred entries. So once a
   card has gone up under the color key, a small copy of it stays in
   that side's margin, under the key: the side's word and its name, as
   the filings give it. A press opens the copy to the whole card, which
   is read where it is and shut again; nothing scrolls.

   Only where the margins have room for it: from about 1380px wide,
   where the key is stuck under the nav and there is a column's width
   of margin beside the rail. Narrower, the margin is too thin for a
   name and the key already says which side is which. It goes when the
   key does, at the end of the chronology, riding up with it.

   The copies are made here and nowhere else, so the cards stay the one
   place a side is described. search.js leaves them out. Not in the
   Restricted Section, whose volumes have their own dress. */

(() => {
  if (location.pathname.includes('/restricted-section/')) return;
  const band = document.querySelector('.band-time');
  const key = band?.querySelector('.tl-key');
  const first = band?.querySelector('.tl-first');
  const nav = document.querySelector('.site-nav');
  if (!key || !first || !nav) return;
  const cards = [...first.children].filter((el) => el.matches('.party'));
  if (!cards.length) return;

  const EDGE = 14;     /* clear of the window's edge and of the rail's column */
  const GAP = 14;      /* under the key */
  const MIN = 128;     /* narrower than this and a name will not sit */
  const MAX = 210;
  const OPEN_MIN = 280;
  const OPEN_MAX = 330;

  const text = (el) => el?.textContent.replace(/\s+/g, ' ').trim() || '';

  const kept = cards.map((card) => {
    const side = card.classList.contains('party-p') ? 'p' : 'd';
    const roleEl = card.querySelector('.party-role');
    const meaning = text(roleEl?.querySelector('span'));
    const role = text(roleEl).replace(meaning, '').trim();

    const box = document.createElement('div');
    box.className = `pk pk-${side}`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pk-b';
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', `pk-${side}-x`);
    const r = document.createElement('span');
    r.className = 'pk-role';
    r.textContent = role;
    const m = document.createElement('span');
    m.className = 'pk-mean';
    m.textContent = meaning;
    const n = document.createElement('span');
    n.className = 'pk-name';
    n.textContent = text(card.querySelector('.party-name'));
    btn.append(r, m, n);

    /* The rest of the card, copied as it stands. Its terms still open
       the glossary: that is listened for on the whole page. */
    const more = document.createElement('div');
    more.className = 'pk-x';
    more.id = `pk-${side}-x`;
    more.hidden = true;
    const what = card.querySelector('.party-what');
    if (what) more.append(what.cloneNode(true));
    const rest = card.querySelector('.party-x-in');
    if (rest) for (const el of rest.children) more.append(el.cloneNode(true));
    for (const el of more.querySelectorAll('[id]')) el.removeAttribute('id');

    box.append(btn, more);
    band.append(box);
    return { card, side, box, btn, more };
  });

  function setOpen(k, open) {
    k.box.classList.toggle('is-open', open);
    k.btn.setAttribute('aria-expanded', open);
    k.more.hidden = !open;
  }

  let wasShown = [];
  function place() {
    const navBottom = nav.getBoundingClientRect().bottom;
    const bar = key.getBoundingClientRect();
    const stuck = getComputedStyle(key).position === 'sticky'
      && bar.top <= navBottom + 6 && bar.bottom > navBottom + 1;
    const marginL = bar.left;
    const marginR = innerWidth - bar.right;
    const w = Math.min(MAX, Math.min(marginL, marginR) - 2 * EDGE);
    const room = w >= MIN;

    kept.forEach((k, i) => {
      const c = k.card.getBoundingClientRect();
      const show = stuck && room && c.bottom < bar.bottom + GAP;
      if (show) {
        /* In line with the card it stands for, as far as the margin
           allows: the cards sit near the window's corners. */
        const fromEdge = k.side === 'p' ? c.left : innerWidth - c.right;
        const margin = k.side === 'p' ? marginL : marginR;
        const x = Math.max(EDGE, Math.min(fromEdge, margin - w - EDGE));
        k.box.style.setProperty('--pk-x', `${Math.round(x)}px`);
        k.box.style.setProperty('--pk-top', `${Math.round(bar.bottom + GAP)}px`);
        k.box.style.setProperty('--pk-w', `${Math.round(w)}px`);
        k.box.style.setProperty('--pk-open-w', `${Math.round(Math.max(w, Math.min(OPEN_MAX, Math.max(OPEN_MIN, c.width))))}px`);
      }
      if (show !== wasShown[i]) {
        k.box.classList.toggle('is-shown', show);
        if (!show) setOpen(k, false);
        wasShown[i] = show;
      }
    });
  }

  for (const k of kept) {
    k.btn.addEventListener('click', () => setOpen(k, !k.box.classList.contains('is-open')));
  }

  /* A press outside shuts an open copy, and so does Escape. */
  document.addEventListener('pointerdown', (e) => {
    for (const k of kept) if (!k.box.contains(e.target)) setOpen(k, false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    for (const k of kept) {
      if (!k.box.classList.contains('is-open')) continue;
      const had = k.box.contains(document.activeElement);
      setOpen(k, false);
      if (had) k.btn.focus();
    }
  });

  /* Straight from scroll, which a browser sends at most once a frame,
     and again after anything that can move the first entry. */
  addEventListener('scroll', place, { passive: true });
  addEventListener('resize', place);
  document.addEventListener('click', () => setTimeout(place, 0));
  document.addEventListener('transitionend', place);
  place();
})();

/* ── chronology: one more layer per card ──
   The detail ships open and the toggles ship hidden, so a reader with no
   JavaScript gets everything and no dead controls. This collapses them,
   then arms the transition after a forced reflow so the initial close is
   instant rather than a page-load animation.

   Each button also says what is behind it. A drawer that holds a
   citation and nothing else is not "more", it is the source, so the
   button says Source. Any other drawer says how many documents it links
   to, so a reader knows the sources are there before opening anything. */

(() => {
  const tl = document.querySelector('.tl');
  if (!tl) return;

  let wired = 0;

  for (const card of tl.querySelectorAll('.tl-c')) {
    const btn = card.querySelector('.tl-more');
    const region = card.querySelector('.tl-x');
    if (!btn || !region) continue;

    const label = btn.querySelector('.tl-more-l');
    const links = region.querySelectorAll('.cite-doc').length;
    const bare = !region.querySelector('.tl-x-t') && !!region.querySelector('.tl-cite');
    const shut = bare ? (links > 1 ? 'Sources' : 'Source') : 'More';

    if (links && !bare) {
      const count = document.createElement('span');
      count.className = 'tl-more-n';
      count.textContent = links === 1 ? '1 source' : `${links} sources`;
      btn.append(count);
    }

    label.textContent = shut;
    btn.hidden = false;
    btn.setAttribute('aria-expanded', 'false');
    wired++;

    btn.addEventListener('click', () => {
      const open = card.classList.toggle('is-open');
      btn.setAttribute('aria-expanded', open);
      label.textContent = open ? 'Less' : shut;
    });
  }

  if (!wired) return;

  tl.classList.add('js-collapse');

  /* Commit the collapsed state before the transition exists, so the initial
     close is instant. A forced reflow rather than requestAnimationFrame:
     rAF is paused in a background tab, which would leave the page
     un-animated until it was first looked at. */
  void tl.offsetHeight;
  tl.classList.add('js-anim');
})();

/* ── chronology: which part of the case is on screen ──
   On a wide screen the key stays put as a bar over the chronology,
   naming each side over its column. Its left end says which part of the
   case is passing underneath, read off the page's own dividers: the
   last one to have gone up under the bar.

   The span this writes into ships empty and stays empty without
   JavaScript, so there is no dead label. On a narrow screen the bar is
   an ordinary key and the span is not displayed, so nothing is
   measured there. */

(() => {
  const tl = document.querySelector('.tl');
  const bar = document.querySelector('.tl-key');
  const here = bar?.querySelector('.tk-here');
  if (!tl || !here) return;

  const parts = tl.querySelectorAll('.tl-phase');
  if (!parts.length) return;

  let shown = null;
  let ticking = false;

  function read() {
    ticking = false;

    /* display:none leaves an element with no offsetParent. */
    if (!here.offsetParent) return;

    const line = bar.getBoundingClientRect().bottom + 8;
    let now = null;
    for (const part of parts) {
      if (part.getBoundingClientRect().bottom > line) break;
      now = part;
    }
    if (now === shown) return;
    shown = now;

    const name = now?.querySelector('.tl-phase-l');
    here.textContent = name ? name.textContent.replace(/\s+/g, ' ').trim() : '';
    here.classList.toggle('is-on', !!name);
  }

  /* One read per frame at most, and only geometry: nothing here writes
     anything that could move the dividers it is measuring. */
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(read);
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  read();
})();

/* ── chronology: a bookmark ──
   A reader can leave one bookmark on the rail. A press on an entry's
   mark keeps that entry, a press on the same mark lets it go, and a
   press on another mark moves the bookmark there. While one is kept, a
   button at the foot of the window goes back to it from anywhere on the
   page, its arrow saying which way that is.

   The marks are drawn by the stylesheet and cannot be pressed, so each
   gets a real button laid over it, with no text of its own and a label
   for anyone who cannot see it. All of it is made here, so a reader with
   no JavaScript has no dead controls.

   The bookmark is remembered in this browser, one per page, so it is
   still there when the reader comes back. Storage can be refused (a
   private window, blocked site data), and then it lasts as long as the
   page does.

   Case chronologies only: the Restricted Section's volumes share the
   rail but are not given this. */

(() => {
  const tl = document.querySelector('.band-time .tl');
  if (!tl || document.body.classList.contains('vol')) return;

  const entries = [...tl.querySelectorAll('.tl-ev[id]:not(.tl-stub)')];
  if (entries.length < 2) return;

  const KEY = `cc-bookmark:${location.pathname}`;

  const remembered = () => {
    try { return localStorage.getItem(KEY); } catch { return null; }
  };

  const remember = (id) => {
    try {
      if (id) localStorage.setItem(KEY, id);
      else localStorage.removeItem(KEY);
    } catch { /* kept for this visit only, which is all that is lost */ }
  };

  const tidy = (s) => s.replace(/\s+/g, ' ').trim();

  /* The date on an entry's card, without the ruling's stamp that shares
     its line. */
  function dateOf(ev) {
    const line = ev.querySelector('.tl-date');
    if (!line) return '';
    const copy = line.cloneNode(true);
    for (const chip of copy.querySelectorAll('.chip')) chip.remove();
    return tidy(copy.textContent);
  }

  const headOf = (ev) => tidy(ev.querySelector('.tl-h')?.textContent || '');

  const nameOf = (ev) => [headOf(ev), dateOf(ev)].filter(Boolean).join(', ') || 'this entry';

  let kept = null;
  const pins = new Map();

  for (const ev of entries) {
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'tl-pin';
    pin.title = 'Bookmark this';
    pin.setAttribute('aria-pressed', 'false');
    pin.setAttribute('aria-label', `Bookmark: ${nameOf(ev)}`);

    /* On a phone the first entry's mark is drawn off its own card, below
       the two sides' cards, so that is where its button goes: the card is
       the one place in that row the stylesheet can find the mark from at
       every width. */
    const home = (ev.classList.contains('tl-first') && ev.querySelector(':scope > .tl-c')) || ev;
    home.append(pin);
    pins.set(ev, pin);

    pin.addEventListener('click', () => keep(kept === ev ? null : ev, pin));
  }

  tl.classList.add('js-pins');

  /* A "Covered above" link on a card goes up to the card that tells that
     story in full. It stays an ordinary in-page link, so the page jumps
     and the entry it lands on is ringed as any addressed entry is. Here
     it also keeps the card the reader is leaving, so the button at the
     foot of the window brings them back, and the link's title says so.
     It takes the place of any bookmark already kept: there is one. */
  for (const a of tl.querySelectorAll('.tl-see a[href^="#"]')) {
    const from = a.closest('.tl-ev');
    if (!pins.has(from)) continue;
    a.title = 'Goes up to that card and bookmarks this one, so you can come back';
    a.addEventListener('click', () => { if (kept !== from) keep(from); });
  }

  /* The way back. Dark, so it is found at a glance among the page's
     pale controls, and it names the date it goes to. */
  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'tl-bm';
  go.innerHTML =
    '<svg class="tl-bm-i" viewBox="0 0 10 14" aria-hidden="true"><path d="M0 0h10v14L5 10.4 0 14z"/></svg>' +
    '<span class="tl-bm-l">Bookmark</span>' +
    '<span class="tl-bm-d"></span>' +
    '<span class="tl-bm-a" aria-hidden="true"></span>';
  document.body.append(go);

  const goDate = go.querySelector('.tl-bm-d');
  const goWay = go.querySelector('.tl-bm-a');

  /* What a press on a mark did, said beside the mark and then gone. It
     is a status region, so a screen reader hears the same words. It is
     placed in the page and not the window, so it stays with its mark if
     the reader scrolls while it is up. */
  const pop = document.createElement('div');
  pop.className = 'tl-bm-pop';
  pop.setAttribute('role', 'status');
  document.body.append(pop);

  function say(text, pin) {
    pop.textContent = text;
    pop.classList.remove('is-on');

    /* Centred over the mark, unless that would put it off the side of
       the window, which on a phone it would: the rail is at the left
       edge there. Its tip stays pointing at the mark either way. */
    const r = pin.getBoundingClientRect();
    const mid = r.left + r.width / 2;
    const half = pop.offsetWidth / 2;
    const x = Math.min(Math.max(mid, half + 10), document.documentElement.clientWidth - half - 10);

    pop.style.left = `${x + scrollX}px`;
    pop.style.top = `${r.top + scrollY}px`;
    pop.style.setProperty('--tip', `${mid - x}px`);

    void pop.offsetWidth;
    pop.classList.add('is-on');
  }

  function keep(ev, from) {
    if (kept) {
      const was = pins.get(kept);
      kept.classList.remove('is-kept', 'is-found');
      was.setAttribute('aria-pressed', 'false');
      was.title = 'Bookmark this';
    }

    kept = ev;
    remember(ev?.id);
    go.classList.toggle('is-on', !!ev);

    if (ev) {
      const pin = pins.get(ev);
      ev.classList.add('is-kept');
      pin.setAttribute('aria-pressed', 'true');
      pin.title = 'Remove the bookmark';
      goDate.textContent = dateOf(ev);
      go.title = headOf(ev);
      go.setAttribute('aria-label', `Go to your bookmark: ${nameOf(ev)}`);
      aim();
    }

    if (from) say(ev ? 'Bookmarked!' : 'Bookmark removed', from);
  }

  /* Which way the bookmark is from here: up, down, or on screen. */
  let ticking = false;

  function aim() {
    ticking = false;
    if (!kept) return;
    const r = (kept.querySelector(':scope > .tl-c') || kept).getBoundingClientRect();
    const way = r.bottom < 100 ? 'up' : r.top > innerHeight - 70 ? 'down' : '';
    goWay.textContent = way === 'up' ? '↑' : way === 'down' ? '↓' : '';
  }

  window.addEventListener('scroll', () => {
    if (!kept || ticking) return;
    ticking = true;
    requestAnimationFrame(aim);
  }, { passive: true });

  window.addEventListener('resize', aim);

  /* Going back. The entry's own scroll margin lands it clear of the nav
     and the bar, and the page's smooth scrolling is already off for a
     reader who has asked for less movement. Focus goes to the entry's
     mark, so the keyboard is where the eye is, and the outline pulses
     once on arrival. */
  go.addEventListener('click', () => {
    if (!kept) return;
    const ev = kept;

    pins.get(ev).focus({ preventScroll: true });

    onArrival(landing(ev), () => {
      if (kept !== ev) return;
      ev.classList.remove('is-found');
      void ev.offsetWidth;
      ev.classList.add('is-found');
    });

    ev.scrollIntoView({ block: 'start' });
  });

  const saved = remembered();
  const was = saved && document.getElementById(saved);
  if (was && pins.has(was)) keep(was);
})();

/* ── jump links, and the way back ──
   Where the text names another place on the same page ("Dispute 7",
   "Route A below"), the name is a link to it: a.jump, an ordinary
   in-page anchor, so with no script it is an ordinary jump.

   What this adds: the link's title says what is at the other end, taken
   from the page so the two cannot drift apart; a flow card opens as the
   reader gets to it, since what it says is what they went for; the place
   is lit for a moment; and a button at the foot of the window goes back
   to the link, at the height in the window it was pressed at.

   Jumps can be made one after another, so the spots are kept as a pile
   and the button goes back through them, latest first. A spot is let go
   once it has been off the screen and is on it again, however the reader
   got there: the button, the browser's own Back, or scrolling. Until it
   has been off the screen there is nothing to go back to and no button.
   The cross is for a reader who means to stay where they are. */

(() => {
  const links = document.querySelectorAll('a.jump[href^="#"]');
  if (!links.length) return;

  const FOLD = '.cf-card, .cf-part';
  const placeOf = (link) => document.getElementById(link.hash.slice(1));
  const tidy = (el) => el?.textContent.replace(/\s+/g, ' ').trim() || '';

  for (const link of links) {
    const place = placeOf(link);
    const head = place?.querySelector('.row-q, .cf-h');
    if (!head) continue;
    const number = head.querySelector('.row-n');
    link.title = number
      ? `${tidy(number)}. ${tidy(head).slice(tidy(number).length).trim()}`
      : tidy(head);
  }

  const bar = document.createElement('div');
  bar.className = 'jump-back';
  bar.innerHTML =
    '<button type="button" class="jump-back-go">' +
    '<span class="jump-back-a" aria-hidden="true"></span>Return to your spot</button>' +
    '<button type="button" class="jump-back-x" aria-label="Stay here and dismiss this button" title="Stay here">' +
    '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1 1l8 8M9 1L1 9"/></svg></button>';
  document.body.append(bar);

  const go = bar.querySelector('.jump-back-go');
  const way = bar.querySelector('.jump-back-a');
  let spots = [];

  /* Opens whatever el is folded away in. Without the cards' transition,
     so that what is measured next is where things will be. */
  function unfold(el) {
    const drawer = el.closest('details');
    if (drawer) drawer.open = true;

    const card = el.closest(FOLD);
    if (!card || card.classList.contains('is-open')) return;
    const btn = [...card.querySelectorAll('.cf-more')].find((b) => b.closest(FOLD) === card);
    if (!btn) return;
    const flow = card.closest('.cf');
    flow.classList.remove('js-anim');
    btn.click();
    void flow.offsetHeight;
    flow.classList.add('js-anim');
  }

  function light(el) {
    el.classList.add('is-landed');
    setTimeout(() => el.classList.remove('is-landed'), 1600);
  }

  /* Whether the latest spot is on screen, and which way it is if not. A
     link in a drawer the reader has since shut has no box of its own, so
     the nearest thing round it that has one stands in for it. */
  function aim() {
    const spot = spots.at(-1);
    if (!spot) { bar.classList.remove('is-on'); return; }

    let el = spot.link;
    while (!el.getClientRects().length && el.parentElement) el = el.parentElement;
    const r = el.getBoundingClientRect();

    if (r.bottom > 44 && r.top < innerHeight) {
      if (!spot.left) return;
      spots.pop();
      aim();
      return;
    }

    spot.left = true;
    way.textContent = r.top < 0 ? '↑' : '↓';
    bar.classList.add('is-on');
  }

  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a.jump[href^="#"]');
    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const place = placeOf(link);
    if (!place) return;

    spots = spots.filter((spot) => spot.link !== link);
    spots.push({ link, at: link.getBoundingClientRect().top, left: false });
    bar.classList.remove('is-on');

    /* A link to where the address already points makes no new step in the
       browser's history, and Back would then skip this spot. */
    if (location.hash === link.hash) {
      history.replaceState(history.state, '', location.pathname + location.search);
    }

    unfold(place);
    onArrival(landing(place), () => light(place));
  });

  go.addEventListener('click', () => {
    const spot = spots.pop();
    if (!spot) return;

    unfold(spot.link);
    const at = Math.min(Math.max(spot.at, 60), innerHeight - 80);
    const top = scrollY + spot.link.getBoundingClientRect().top - at;

    onArrival(top, () => light(spot.link));
    spot.link.focus({ preventScroll: true });
    window.scrollTo({ top });
    aim();
  });

  bar.querySelector('.jump-back-x').addEventListener('click', () => {
    spots = [];
    aim();
  });

  window.addEventListener('scroll', aim, { passive: true });
  window.addEventListener('resize', aim);
})();

/* ── exhibit wash: the parallax ──
   The two strips of recreated exhibits are translated at a fraction of
   the scroll, so the argument moves over evidence that lags behind it.
   Left and right run at different rates: the two sides of this case do
   not keep step anywhere else either.

   Transform only, written inside a frame, so the whole thing stays on
   the compositor and never triggers layout. */

(() => {
  const layer = document.querySelector('.exhibits');
  if (!layer) return;

  const cols = [
    { strip: document.querySelector('.ex-col-p .ex-strip'), rate: 0.42 },
    { strip: document.querySelector('.ex-col-d .ex-strip'), rate: 0.30 }
  ];
  if (!cols[0].strip || !cols[1].strip) return;

  const slow = window.matchMedia('(prefers-reduced-motion: reduce)');
  let bound = false;
  let ticking = false;
  let pending = false;

  /* A strip that only moves at 42% of the scroll still has to be under
     the viewport when the page has run out. Measure one pass of the
     cards, then lay down as many copies as the page is long enough to
     need. The layer is fixed, so none of this can feed back into the
     document height it is measuring.

     The pass is measured every time, from however many copies are down:
     the cards rewrap when the window changes width and when the mono
     face arrives, so a height taken once goes stale, and a strip laid
     down by it can run out before the page does. */
  function fill(col) {
    col.seed ??= col.strip.innerHTML;
    const unit = col.strip.offsetHeight / (col.copies || 1);
    if (!unit) return;

    const run = document.documentElement.scrollHeight - window.innerHeight;
    const need = run * col.rate + window.innerHeight + 240;
    const copies = Math.max(1, Math.ceil(need / unit));
    if (copies === col.copies) return;

    col.strip.innerHTML = col.seed.repeat(copies);
    col.copies = copies;
  }

  function place() {
    const y = window.scrollY;
    for (const col of cols) {
      col.strip.style.transform = `translateY(${(-y * col.rate).toFixed(2)}px)`;
    }
    ticking = false;
  }

  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(place);
  }

  /* Off below 1280px, where the layer is display:none and there is no
     outer page to wash, and off for a reader who has asked for less
     movement — in that case the CSS leaves the strips visible but
     still, which is the point of the setting. */
  function sync() {
    pending = false;

    const on = !slow.matches && window.getComputedStyle(layer).display !== 'none';

    if (on && !bound) {
      window.addEventListener('scroll', onScroll, { passive: true });
      bound = true;
    } else if (!on && bound) {
      window.removeEventListener('scroll', onScroll);
      bound = false;
    }

    if (!on) {
      for (const col of cols) col.strip.style.transform = '';
      return;
    }

    for (const col of cols) fill(col);
    place();
  }

  function resync() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(sync);
  }

  window.addEventListener('resize', resync);

  /* The ledger drawers and the chronology cards both change the height
     of the page as they open, which changes how much strip is needed.
     Watching the body catches those, and web-font swap, without either
     control having to know this layer exists. */
  new ResizeObserver(resync).observe(document.body);

  slow.addEventListener('change', resync);

  sync();
})();

/* ── back to top ──
   The button is needed exactly when the top of the page is not on
   screen, which is what an IntersectionObserver on the masthead reports
   directly. No scroll handler, nothing per frame.

   It ships with the hidden attribute and is only revealed here, so a
   reader with no JavaScript never sees a dead control - the same
   bargain as the section pills above. The anchor itself would work
   without any of this; what needs the script is knowing when to offer
   it. */

(() => {
  const btn = document.querySelector('.to-top');
  const mast = document.querySelector('.masthead');
  if (!btn || !mast) return;

  btn.hidden = false;

  /* Section navigation steps aside by exactly the width of this button,
     and CSS has no way to ask for that, so it is published here as a
     custom property. Measured rather than hardcoded: the label is one
     line of mono, and its width moves with the reader's base font size,
     with zoom, and with whether the web font has arrived yet. */
  const publishWidth = () => {
    document.documentElement.style.setProperty('--totop-w', `${btn.offsetWidth}px`);
  };

  publishWidth();

  /* Re-measured whenever any of that can have changed. Watching the
     button itself rather than the window, because the things that change
     its width mostly are not resizes: the mono face arriving, the
     reader's base font size, page zoom. A ResizeObserver catches all of
     them and nothing else. Publishing the width cannot change the
     button's own size, so this cannot feed back on itself. */
  new ResizeObserver(publishWidth).observe(btn);

  /* The class on the root is what lets the section pill step aside for
     this button, and only while it is actually out: without it the pill
     would sit beside an empty slot for the first screen of the page. */
  new IntersectionObserver((entries) => {
    const out = !entries.at(-1).isIntersecting;
    btn.classList.toggle('is-on', out);
    document.documentElement.classList.toggle('has-to-top', out);
  }).observe(mast);
})();

/* ── terms: from the page into the glossary ──
   Each marked word is already a working anchor into the glossary, so
   this adds only what an anchor cannot do: open the panel, bring the
   entry into view inside its own scroll, and light it so the eye lands
   on the right row rather than merely the right panel.

   The default is prevented, which means the URL is left alone. Nobody
   wants a page of citations to fill their history with #t-deposition,
   and the reader's place on a twenty-screen page is worth more than a
   linkable fragment. */

(() => {
  const gloss = document.querySelector('.gloss');
  const panel = document.querySelector('.gloss-p');
  if (!gloss || !panel) return;

  const unlight = () => panel.querySelector('.is-found')?.classList.remove('is-found');

  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a.term');
    if (!a) return;

    const row = document.getElementById(a.dataset.term)?.parentElement;
    if (!row) return;                       /* let the anchor do its own work */

    e.preventDefault();
    gloss.open = true;

    /* Reading clientHeight after opening forces the layout the scroll
       position depends on. */
    panel.scrollTop = row.offsetTop - (panel.clientHeight / 2) + (row.offsetHeight / 2);

    /* One entry lit at a time. The reflow between taking the class off
       and putting it back restarts the flare when the same term is asked
       for twice. */
    unlight();
    void row.offsetWidth;
    row.classList.add('is-found');
  });

  /* The entry stays lit for as long as the panel is open, and the panel
     can be closed three ways: its own button, Escape, or a press outside
     it. This is the one place that hears about all of them. Opened again
     from the button, the glossary is a list with nothing singled out. */
  gloss.addEventListener('toggle', () => {
    if (!gloss.open) unlight();
  });

  /* Escape closes it, the way every other panel on the web does. */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && gloss.open) {
      gloss.open = false;
      gloss.querySelector('.gloss-b').focus();
    }
  });

  /* So does a press anywhere outside it. A press, not a click and not a
     pointerdown: a finger put down to scroll the page ends in
     pointercancel and never reaches pointerup, so reading on with the
     definition still open works on a phone; and a mouse that travels
     between down and up is selecting text, not dismissing anything.
     Pointer events rather than click because Safari on iOS does not
     send a click from plain text to the document at all.

     A marked word is left to the handler above, which is about to want
     the panel open. Focus is not moved: the reader has just said where
     their attention is. */
  const SLOP = 6;
  let down = null;

  document.addEventListener('pointerdown', (e) => {
    down = gloss.open && !gloss.contains(e.target)
      ? { x: e.clientX, y: e.clientY }
      : null;
  });

  document.addEventListener('pointerup', (e) => {
    const from = down;
    down = null;
    if (!from || !gloss.open || gloss.contains(e.target)) return;
    if (e.target.closest?.('a.term')) return;
    if (Math.abs(e.clientX - from.x) > SLOP || Math.abs(e.clientY - from.y) > SLOP) return;
    gloss.open = false;
  });
})();

/* ── reader credits ──
   A .credit is text that changed because a reader wrote in. Its note
   (.credit-n, off the screen) says which correction; this puts the
   same words up in a bubble over it. A mouse shows it while over the
   text, the keyboard while the text has focus, and a finger by tapping,
   which a second tap, a press anywhere else or Escape takes down.

   The bubble goes over the line the pointer is on, not over the first
   line of the passage, since a credit can run several lines and the
   reader's eye is where the pointer is. One bubble for the page. */

(() => {
  const credits = document.querySelectorAll('.credit');
  if (!credits.length) return;

  const pop = document.createElement('div');
  pop.className = 'credit-pop';
  pop.setAttribute('aria-hidden', 'true');
  document.body.append(pop);

  let on = null;      /* the credit showing */
  let line = null;    /* the line box it is showing over */
  let pressed = null; /* the credit a pointer has just pressed, so the focus that press brings is not a keyboard focus */
  let kind = '';      /* what pressed it: mouse, touch or pen */

  const lineAt = (el, x, y) => {
    const rects = [...el.getClientRects()];
    if (y != null) {
      const hit = rects.find((r) => y >= r.top - 1 && y <= r.bottom + 1 && x >= r.left - 2 && x <= r.right + 2);
      if (hit) return hit;
    }
    return rects[0];
  };

  function show(el, x, y) {
    const r = lineAt(el, x, y);
    if (!r) return;
    if (on && on !== el) on.classList.remove('is-on');
    on = el;
    line = r;
    el.classList.add('is-on');
    pop.textContent = (el.querySelector('.credit-n')?.textContent.trim() ?? '').replace(/\.$/, '');

    const vw = document.documentElement.clientWidth;
    const mid = Math.min(Math.max(x ?? r.left + r.width / 2, r.left), r.right);
    const w = pop.offsetWidth;
    const left = Math.min(Math.max(mid, w / 2 + 10), vw - w / 2 - 10);
    const below = r.top - pop.offsetHeight - 14 < 8;
    const tip = Math.min(Math.max(mid - left, -w / 2 + 10), w / 2 - 10);

    pop.classList.toggle('is-below', below);
    pop.style.left = `${left + scrollX}px`;
    pop.style.top = `${(below ? r.bottom : r.top) + scrollY}px`;
    pop.style.setProperty('--tip', `${tip}px`);
    pop.classList.add('is-on');
  }

  function hide() {
    on?.classList.remove('is-on');
    on = line = null;
    pop.classList.remove('is-on');
  }

  for (const el of credits) {
    el.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') show(el, e.clientX, e.clientY);
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || on !== el) return;
      const r = lineAt(el, e.clientX, e.clientY);
      if (r && line && r.top !== line.top) show(el, e.clientX, e.clientY);
    });
    el.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && on === el) hide();
    });
    el.addEventListener('pointerdown', (e) => { pressed = el; kind = e.pointerType; });
    el.addEventListener('focus', () => {
      if (pressed !== el) show(el);
    });
    el.addEventListener('blur', () => {
      if (on === el) hide();
    });
    /* The kind of pointer is read from the press, not the click: older
       Safari sends a click with no pointerType at all. */
    el.addEventListener('click', (e) => {
      pressed = null;
      if (kind === 'mouse') return;
      if (on === el) { hide(); el.blur(); } else show(el, e.clientX, e.clientY);
    });
  }

  document.addEventListener('pointerdown', (e) => {
    if (on && !e.target.closest?.('.credit')) hide();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && on) hide();
  });
  addEventListener('resize', () => { if (on) hide(); });
})();

/* ── the locked door ──
   A courtroom is locked until the court has sat in it. The case page
   says so itself: data-door-lock goes on the slot its Courtroom door
   stands in for as long as the case's courtroom page lists no day in
   court, and comes off when the first one is added. Nothing here
   checks. The two pages are edited by the same hand.

   Behind a locked door there is still a room, drawn and mostly empty,
   and a reader who wants to see it can break the lock. That lasts as
   long as the page does. Nothing is remembered, so the lock is back on
   a reload, in a new tab, and whenever the reader comes back to the
   page: it says something about the case, and that is as true the
   second time as the first.

   The lock is hung here rather than in the markup, so a reader with no
   JavaScript gets a plain link to the room and never a padlock with
   nothing to take it off.

   The hub has a door of its own that wears the same lock, and wears it
   always: its slot carries data-door-lock for good, not until a first
   hearing. That door has no words under it and names its own padlock,
   so both of those are only handled here when they are there. */

(() => {
  const slot = document.querySelector('[data-door-lock]');
  if (!slot) return;

  const door = slot.querySelector('.door');
  const btn = slot.querySelector('.door-unlock');
  const label = slot.querySelector('.door-go-l');
  if (!door || !btn) return;

  const href = door.getAttribute('href');
  /* What the door says when it is only a door, kept to put back. */
  const words = label ? label.textContent : '';
  let locked = false;
  let leaving;

  /* Locked: no href, so the door is neither a link nor a tab stop, and
     the padlock is the one control on it. */
  function lock() {
    clearTimeout(leaving);
    locked = true;
    door.removeAttribute('href');
    if (label) label.textContent = 'Locked · no hearing yet';
    slot.classList.remove('is-unlocked');
    slot.classList.add('is-locked');
    btn.classList.remove('is-broken', 'is-rattled');
    btn.hidden = false;
  }

  /* The broken lock, cleared off the floor. Not if the door has been
     locked again in the meantime: a timer set before the reader left
     can come due after they are back. */
  function gone() {
    if (!locked) btn.hidden = true;
  }

  if (!btn.hasAttribute('aria-label')) btn.setAttribute('aria-label', 'Unlock the Courtroom View');
  lock();

  /* Trying the door rattles the lock, which is how a reader who has not
     noticed the padlock finds out where it is. */
  door.addEventListener('click', () => {
    if (!locked) return;
    btn.classList.remove('is-rattled');
    void btn.offsetWidth;
    btn.classList.add('is-rattled');
  });

  btn.addEventListener('click', () => {
    if (!locked) return;
    locked = false;
    btn.classList.remove('is-rattled');

    door.setAttribute('href', href);
    if (label) label.textContent = words;
    slot.classList.remove('is-locked');
    /* Unlocked by the reader, as against never locked: the stylesheet
       brings the light up behind the transom for one and not the
       other. */
    slot.classList.add('is-unlocked');
    btn.classList.add('is-broken');

    /* The button is about to leave, and focus must not leave with it.
       The door is taller than a small screen, and the reader is already
       looking at it, so the page is not to be moved to show it. */
    door.focus({ preventScroll: true });

    /* For a reader with motion turned down, where the stylesheet cuts
       the fall to nothing and the event may not be worth waiting on. */
    leaving = setTimeout(gone, 1100);
  });

  btn.addEventListener('animationend', (e) => {
    if (e.target === btn) gone();
  });

  /* Back from somewhere else, on a page the browser kept as it was
     left: unlocked, and as likely as not with the door standing open.
     The leaves are given the half second they take to shut before the
     lock goes back on them. */
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) setTimeout(lock, 500);
  });
})();

/* ── the doors, opening ──
   A door that is a link opens before it is gone through: the leaves
   swing, and the page follows when they have. The swing is the
   stylesheet's. All this does is hold the navigation for as long as it
   takes, and start fetching the page behind the door meanwhile, so the
   half second is spent on the wait rather than added to it.

   It stands aside for anything that is not a plain click on a plain
   link. A click with a modifier held is asking for a new tab or a new
   window and gets one, a locked door has no href and is the lock's
   business, and a reader with motion turned down goes straight
   through.

   A page brought back from the back/forward cache comes back exactly
   as it was left, which is with a door standing open, so the doors are
   shut again when it is shown. */

(() => {
  const doors = document.querySelectorAll('.door');
  if (!doors.length) return;

  /* A little short of the stylesheet's 0.56s. The end of the swing is
     the leaves settling, and the page can go while they do. A heavier
     door says how long it takes in data-swing, by the same rule. */
  const SWING = 520;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');

  for (const door of doors) {
    door.addEventListener('click', (e) => {
      const href = door.getAttribute('href');
      if (!href) return;
      if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (still.matches) return;
      /* Already open and waiting on the network: a second press is not
         made to wait for a second swing. */
      if (door.classList.contains('is-open')) return;

      e.preventDefault();
      door.classList.add('is-open');

      const ahead = document.createElement('link');
      ahead.rel = 'prefetch';
      ahead.href = href;
      document.head.append(ahead);

      setTimeout(() => { window.location.href = href; }, Number(door.dataset.swing) || SWING);
    });
  }

  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    for (const door of doors) door.classList.remove('is-open');
  });
})();

/* ── the courtroom ──
   Three things on this page are data and none of them is in this file.
   The people are the list beside the plan: one row each, saying which
   seat, between which entries of the chronology, and at which of them
   a source puts that person in the room. The notes on the parts of the
   room are rows in the same list. The moments are the chronology
   itself, fetched from its own page and read out of its markup, so a
   card added there is a tick here with nobody having to remember to add
   it twice.

   From those the script draws the room for whichever moment the line is
   on. A person is one of three things at any moment: in the room, on a
   screen, or part of the case and not recorded there, which on most
   dates is because the step was taken on paper and nobody was in court
   at all. A part of the room with nobody in it gets a question mark
   that says why.

   Everything drawn is a real button laid over the plan, so it takes a
   pointer, a finger and the keyboard alike, and what it opens is a row
   of the list. The list itself shows only who was in the room at that
   moment; everyone and everything else is on the plan.

   When the bar first comes into view the line moves by itself, to two
   moments picked at random from the ones with somebody in the room and
   then back to where it started, because nothing about a line on a bar
   says it can be moved.

   If the chronology cannot be fetched the bar never appears, and the
   page stays what it is without a script: an empty plan and two lists. */

(async () => {
  const root = document.querySelector('.cr');
  if (!root) return;

  const plan = root.querySelector('.cr-plan');
  const svg = root.querySelector('.cr-svg');
  const bar = root.querySelector('.ct');
  const track = root.querySelector('.ct-track');
  const ticks = root.querySelector('.ct-ticks');
  const line = root.querySelector('.ct-line');
  const prev = root.querySelector('.ct-prev');
  const next = root.querySelector('.ct-next');
  const panel = root.querySelector('.cm');
  const list = root.querySelector('.cr-cast');
  if (!plan || !svg || !bar || !track || !ticks || !line || !prev || !next || !panel || !list) return;

  const legend = root.querySelector('.cr-key');
  const days = root.querySelector('.cr-days');
  const switches = root.querySelector('.ct-switch');
  const stretches = switches ? [...switches.children] : [];

  /* Everything the line rewrites as it moves is in the page from the
     start, so it is looked up once: the parts of the moment's panel, and
     the parts of the drawing that are filled in or measured. */
  const cm = {
    n: panel.querySelector('.cm-n'),
    date: panel.querySelector('.cm-date'),
    who: panel.querySelector('.cm-who'),
    title: panel.querySelector('.cm-h'),
    body: panel.querySelector('.cm-b'),
    room: panel.querySelector('.cm-room'),
    link: panel.querySelector('.cm-link')
  };
  const areas = [...svg.querySelectorAll('.cr-area')];
  const jurors = [...svg.querySelectorAll('.cr-seat-j')];
  const pubs = [...svg.querySelectorAll('.cr-pub')];
  const seats = new Map();         /* seat name -> its circle on the plan */
  const zones = new Map();         /* part of the room -> its box on the plan */
  for (const c of svg.querySelectorAll('.cr-seat[data-seat]')) {
    if (!seats.has(c.dataset.seat)) seats.set(c.dataset.seat, c);
  }
  for (const z of svg.querySelectorAll('.cr-zone[data-zone]')) {
    if (!zones.has(z.dataset.zone)) zones.set(z.dataset.zone, z);
  }

  const src = root.dataset.chronology;
  const view = svg.viewBox.baseVal;
  const all = [...list.querySelectorAll('.cr-who')];
  const rows = all.filter((row) => !row.classList.contains('cr-about'));
  const abouts = all.filter((row) => row.classList.contains('cr-about'));

  const moments = [];
  const index = new Map();         /* entry id -> position in moments */
  const names = {};                /* side -> the name the chronology's key gives it */
  const sits = new Map();          /* entry id -> { kind, li }: the days something happened in a room */
  const statusLine = new Map();    /* a person's row -> the line saying which of the three they are */
  let opens = 0;
  let now = -1;
  let nodes = [];
  let pop = null;                  /* the card that is up, { el, hint, node }, or nothing */
  let pinned = null;
  let via = 'mouse';               /* how the reader last acted: mouse, touch, pen or key */
  let touring = false;             /* the line is moving by itself, or is waiting to */
  let tourTimer = 0;
  let tourWatch = null;
  let spacedFor = 0;               /* the width of bar the year labels were last spaced for */
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');

  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

  function sideOf(li) {
    const c = li.classList;
    return c.contains('tl-p') ? 'p' : c.contains('tl-d') ? 'd' : c.contains('tl-court') ? 'court' : 'n';
  }

  /* ── reading the chronology ── */
  function read(doc) {
    const key = doc.querySelector('.tl-key');
    if (key) {
      names.p = text(key.querySelector('.tk-p'));
      names.d = text(key.querySelector('.tk-d'));
      names.court = text(key.querySelector('.tk-c'));
    }
    /* A page can name the fourth lane itself. Where the court gives a
       voice to someone who is neither side, "off the docket" is wrong. */
    names.n = root.dataset.neither || 'Off the docket';

    /* A card that only holds a place, on a case nobody has written yet,
       is not a moment of that case. With nothing else on the rail the
       bar never appears, and the room stays a plan and two lists. */
    for (const li of doc.querySelectorAll('.tl > li.tl-ev:not(.tl-stub)')) {
      const date = li.querySelector('.tl-date');
      const body = li.querySelector('.tl-b');
      const chip = date?.querySelector('.chip');
      let when = '';
      if (date) {
        const d = date.cloneNode(true);
        d.querySelector('.chip')?.remove();
        when = text(d);
      }
      index.set(li.id, moments.length);
      moments.push({
        id: li.id,
        side: sideOf(li),
        key: li.classList.contains('is-key'),
        date: when,
        ruling: text(chip),
        title: text(li.querySelector('.tl-h')),
        body: body ? body.innerHTML : ''
      });
    }
  }

  function readSittings() {
    for (const li of root.querySelectorAll('.cr-sits > li')) {
      for (const id of (li.dataset.at || '').split(/\s+/)) {
        if (id) sits.set(id, { kind: li.dataset.kind, li });
      }
    }
  }

  /* court: a sitting in this room. away: it happened in some other
     room. other: it happened somewhere no source puts in this room, or
     says no more about (a grand jury, another case, a hearing whose
     courtroom is not named). paper: a filing, a written order, or
     something off the docket. */
  function kindOf(i) {
    const s = sits.get(moments[i].id);
    return s ? s.kind : 'paper';
  }

  /* ── who is there ──
     A row with no dates is there from the moment the room opens. An
     entry id that the chronology no longer has is treated as no limit,
     so a retitled card leaves someone seated too long, never drops
     them from the room without a trace. */
  function at(attr, row) {
    return (row.getAttribute(attr) || '').split(/\s+/)
      .filter((id) => id && index.has(id))
      .map((id) => index.get(id));
  }

  function present(row, i) {
    if (row.hasAttribute('data-before')) return i < opens;
    if (i < opens) return false;
    if (row.hasAttribute('data-at')) return at('data-at', row).includes(i);
    if (at('data-not', row).includes(i)) return false;
    const from = at('data-from', row);
    const gone = at('data-gone', row);
    if (from.length && i < from[0]) return false;
    if (gone.length && i >= gone[0]) return false;
    return true;
  }

  /* in: a source places them in the room. remote: on a screen.
     case: part of the case at this point, and no more than that. */
  function status(row, i) {
    if (kindOf(i) !== 'court') return 'case';
    /* Known to have been somewhere else, which is more than not known
       to have been here. Drawn the same; said differently. */
    if (at('data-away', row).includes(i)) return 'away';
    if (at('data-remote', row).includes(i)) return 'remote';
    if (row.dataset.in === '*' || at('data-in', row).includes(i)) return 'in';
    return 'case';
  }

  /* Whether anybody is in the room at this moment, in person or on a
     screen: whether the list beside the plan has a person on it. */
  function peopled(i) {
    return rows.some((row) => {
      const st = present(row, i) ? status(row, i) : '';
      return st === 'in' || st === 'remote';
    });
  }

  function statusText(st, kind) {
    if (st === 'in') return 'In the room';
    if (st === 'remote') return 'By video';
    if (st === 'away') return 'Not in the room';
    if (kind === 'court') return 'Not recorded in the room';
    if (kind === 'away') return 'In the case, not in this room';
    if (kind === 'other') return 'In the case, not recorded in this room';
    return 'In the case, nothing in court on this date';
  }

  function zoneOf(seat) {
    if (seat === 'jury') return 'jury';
    if (seat === 'rep') return 'staff';
    if (seat.startsWith('judge')) return 'bench';
    if (seat.startsWith('stand')) return 'stand';
    return seat[0] === 'g' ? 'gallery' : seat[0];
  }

  /* ── the card ── */
  function closePop() {
    pop?.el.remove();
    pinned?.classList.remove('is-open');
    for (const row of all) row.classList.remove('is-lit');
    pop = null;
    pinned = null;
  }

  /* A card that is only being pointed at goes when the pointer does,
     which is no use to a reader who wants to follow one of its links or
     read it against the list. A press makes it stay. Nothing about a
     circle says so, so the card says it, in its own bottom corner, and
     names the gesture the reader is actually using. */
  function hint(stuck, how) {
    if (stuck) return how === 'touch' ? 'tap to close' : how === 'key' ? 'Enter to unstick' : 'click to unstick';
    return how === 'key' ? 'Enter to stick' : 'click to stick';
  }

  function stick(node, how) {
    pop.el.classList.add('is-pinned');
    pop.hint.textContent = hint(true, how);
    pinned = node;
    node.classList.add('is-open');
  }

  /* Let go, and leave the card up: the pointer or the focus is still on
     the circle, so it is back to being a card that is pointed at. */
  function unstick(how) {
    pop.el.classList.remove('is-pinned');
    pop.hint.textContent = hint(false, how);
    pinned.classList.remove('is-open');
    pinned = null;
  }

  function openPop(node, row, pin, how) {
    if (pop?.node === node) {
      if (pin) stick(node, how);
      return;
    }
    closePop();

    const el = document.createElement('div');
    el.className = 'cr-pop';
    el.setAttribute('aria-hidden', 'true');   /* the button is already described by the row */
    el.innerHTML = row.innerHTML;
    const tip = document.createElement('p');
    tip.className = 'cr-hint';
    tip.textContent = hint(false, how);
    el.append(tip);
    pop = { el, hint: tip, node };
    plan.append(el);
    row.classList.add('is-lit');

    if (pin) stick(node, how);

    /* Above the seat when there is room, below it when there is not, and
       never off either edge of the plan. */
    const P = plan.getBoundingClientRect();
    const N = node.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const cx = N.left + N.width / 2 - P.left;
    const left = Math.max(10, Math.min(P.width - w - 10, cx - w / 2));
    const above = N.top - P.top - h - 14;
    /* "Room" is measured from the foot of the bar of moments, which is
       stuck to the top of the window and would otherwise sit on the card. */
    const clear = bar.getBoundingClientRect().bottom + 10;
    let top = (N.top - h - 14 > clear) ? above : (N.bottom - P.top + 14);
    /* A part of the room can be taller than the window has room for
       either way. Then the card sits over it, at its head. */
    if (N.height > 120 && N.top - h - 14 <= clear) top = N.top - P.top + 14;
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  function wire(node, row) {
    node.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse' && !pinned) openPop(node, row, false, 'mouse');
    });
    node.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !pinned) closePop();
    });
    node.addEventListener('focus', () => { if (!pinned) openPop(node, row, false, via); });
    node.addEventListener('blur', () => { if (!pinned) closePop(); });
    node.addEventListener('click', () => {
      if (pinned !== node) { openPop(node, row, true, via); return; }
      /* A second press lets it go. A finger has no "still pointing at
         it" to fall back to, so for a finger letting go is closing. */
      if (via === 'touch') closePop();
      else unstick(via);
    });
  }

  /* Both in the capture phase, so that `via` is already right by the
     time a circle hears about the same press. */
  document.addEventListener('keydown', (e) => {
    via = 'key';
    if (e.key === 'Escape' && pop) closePop();
  }, true);

  document.addEventListener('pointerdown', (e) => {
    via = e.pointerType || 'mouse';
    if (pinned && !pinned.contains(e.target) && !pop?.el.contains(e.target)) closePop();
  }, true);

  /* ── seating ── */
  function button(row, cls) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = cls ? `cr-node ${cls}` : 'cr-node';
    node.setAttribute('aria-label', `${text(row.querySelector('.cr-role'))}: ${text(row.querySelector('.cr-name'))}`);
    node.setAttribute('aria-describedby', row.id);
    return node;
  }

  function frame(node, x0, y0, x1, y1) {
    node.style.left = `${x0 / view.width * 100}%`;
    node.style.top = `${y0 / view.height * 100}%`;
    node.style.width = `${(x1 - x0) / view.width * 100}%`;
    node.style.height = `${(y1 - y0) / view.height * 100}%`;
  }

  function place(row, st) {
    const seat = row.dataset.seat;
    const side = row.dataset.side;
    const jury = seat === 'jury';
    /* A jury is a frame round its seats and not a circle, so it does not
       take the circle's three fills. Its dots carry the difference. */
    const node = button(row, jury
      ? `cr-node-group${st === 'in' ? '' : ' is-ghost'}`
      : `is-${st === 'away' ? 'case' : st}`);
    node.dataset.side = side;

    if (jury) {
      /* One frame round the seats this row speaks for. */
      const [first, last] = (row.dataset.jury || '').split('-').map(Number);
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const juror of jurors) {
        const n = Number(juror.dataset.juror);
        if (n < first || n > last) continue;
        const cx = juror.cx.baseVal.value;
        const cy = juror.cy.baseVal.value;
        x0 = Math.min(x0, cx);
        x1 = Math.max(x1, cx);
        y0 = Math.min(y0, cy);
        y1 = Math.max(y1, cy);
        juror.classList.add('is-on');
        if (side !== 'n') juror.classList.add(`is-${side}`);
        if (st !== 'in') juror.classList.add('is-ghost');
      }
      frame(node, x0 - 19, y0 - 19, x1 + 19, y1 + 19);
    } else {
      const c = seats.get(seat);
      if (!c) return null;
      node.style.left = `${c.cx.baseVal.value / view.width * 100}%`;
      node.style.top = `${c.cy.baseVal.value / view.height * 100}%`;
    }

    plan.append(node);
    wire(node, row);
    return node;
  }

  /* A part of the room, as one thing to point at: the question mark in
     its corner, and the whole of it as the target.

     A row marked cr-field is a part of the room that people are known
     to have been in, without the record saying which seat was whose:
     the lawyers at a table, a jury in its box. It is drawn as a box
     that is always visible, in red, and its card names the people. One
     circle each would claim more than anyone knows. */
  function placeZone(row) {
    const z = zones.get(row.dataset.zone);
    if (!z) return null;
    const field = row.classList.contains('cr-field');
    const node = button(row, field ? 'cr-node-zone cr-node-field' : 'cr-node-zone');
    const x = z.x.baseVal.value;
    const y = z.y.baseVal.value;
    frame(node, x, y, x + z.width.baseVal.value, y + z.height.baseVal.value);
    const q = document.createElement('span');
    q.className = 'cr-q';
    q.setAttribute('aria-hidden', 'true');
    q.textContent = '?';
    node.append(q);
    /* Before the people, so that anyone sitting in this part of the
       room is on top of it and can still be pointed at. */
    plan.insertBefore(node, plan.querySelector('.cr-node'));
    wire(node, row);
    return node;
  }

  /* The public, where a source says the benches had people on them.
     Spread by a fixed stride so that a few look like a few, and so the
     same moment always draws the same room. */
  function crowd(level) {
    const want = level === 'full' ? pubs.length
      : level === 'some' ? Math.round(pubs.length / 2)
      : level === 'few' ? Math.round(pubs.length / 4)
      : 0;
    const on = new Set();
    for (let k = 0; k < want; k++) on.add((k * 7) % pubs.length);
    pubs.forEach((pub, k) => pub.classList.toggle('is-on', on.has(k)));
  }

  function seatRoom(i) {
    closePop();
    for (const node of nodes) node.remove();
    nodes = [];

    for (const juror of jurors) juror.setAttribute('class', 'cr-seat cr-seat-j');

    const kind = kindOf(i);
    const taken = new Set();
    let listed = 0;

    for (const row of rows) {
      const here = present(row, i);
      const st = here ? status(row, i) : '';
      /* The list is who was in the room, in person or on a screen.
         Someone who is in the case and not in the room is still drawn,
         hollow, and their row is what the circle opens. It is only not
         listed. */
      const inRoom = st === 'in' || st === 'remote';
      row.hidden = !inRoom;
      if (!here) continue;
      if (inRoom) listed++;

      row.dataset.status = st === 'away' ? 'case' : st;
      statusLine.get(row).textContent = statusText(st, kind);
      /* Only someone actually there fills a part of the room. A person
         who is in the case and not in the room leaves it empty, and
         empty is what the note is for. */
      if (inRoom) taken.add(zoneOf(row.dataset.seat));

      const node = place(row, st);
      if (node) nodes.push(node);
    }

    /* One note to a part of the room, the first that fits: the specific
       ones are written first in the list. */
    const noted = new Set();
    let level = '';
    for (const note of abouts) {
      const zone = note.dataset.zone;
      const when = note.dataset.when;
      const fits = present(note, i) && !noted.has(zone) &&
                   (!when || when.split(/\s+/).includes(kind)) &&
                   (note.hasAttribute('data-always') || !taken.has(zone));
      /* A note is listed when it is about people: the public, where a
         source says the benches had them, or a red box of people whose
         seats are not recorded. A part of the room that stood empty says
         so on the plan and nowhere else. */
      const crowded = fits && (!!note.dataset.crowd || note.classList.contains('cr-field'));
      note.hidden = !crowded;
      if (!fits) continue;
      noted.add(zone);
      if (crowded) listed++;
      if (zone === 'gallery') level = note.dataset.crowd || '';
      const node = placeZone(note);
      if (node) nodes.push(node);
    }
    crowd(level);

    /* Most moments are steps taken on paper, so most of the time the
       list is this one line, and it says which kind of nobody it is. */
    let none = list.querySelector('.cr-empty');
    if (listed) {
      none?.remove();
    } else {
      if (!none) {
        none = document.createElement('li');
        none.className = 'cr-empty';
        list.append(none);
      }
      none.textContent = i < opens ? 'Nobody yet.'
        : kind === 'court' ? 'Nobody is recorded in the room on this date.'
        : kind === 'away' ? 'Nobody. This did not happen in this room.'
        : kind === 'other' ? 'Nobody is recorded in this room on this date.'
        : 'Nobody. Nothing was heard in court on this date.';
    }
  }

  /* ── the moment ── */
  function roomLine(i, m) {
    const s = sits.get(m.id);
    let tag;
    let body;
    if (i < opens) {
      tag = 'Before the case';
      body = 'This is before the case reached a court, so the room is empty.';
    } else if (s) {
      /* A day can say what it was in its own words, where neither of
         the two usual ones is true: a grand jury in private, another
         case, a hearing whose courtroom no source names. */
      tag = s.li.dataset.tag || (s.kind === 'court' ? 'In court' : 'Not in this room');
      const t = s.li.querySelector('.cr-sit-t');
      const c = s.li.querySelector('.cr-cite');
      body = (t ? t.innerHTML : '') + (c ? ` <span class="cr-cite">${c.innerHTML}</span>` : '');
    } else if (m.side === 'n') {
      tag = 'Outside court';
      body = 'This did not happen in a courtroom. The people drawn are the ones in the case at this point.';
    } else {
      tag = 'On paper';
      body = 'Nothing was heard in court on this date. The step was taken in writing, and the people drawn are the ones in the case at this point.';
    }
    cm.room.innerHTML = `<span class="cm-room-k">${tag}</span> ${body}`;
    cm.room.dataset.kind = i < opens ? 'before' : s ? s.kind : 'paper';
  }

  function show(to) {
    const last = moments.length - 1;
    const i = Math.max(0, Math.min(last, to));
    if (i === now) return;
    now = i;
    const m = moments[i];

    line.style.left = `${last ? i / last * 100 : 50}%`;
    /* A case tried twice has a button for each trial. The one the line
       is inside is the one that is pressed. */
    for (const b of stretches) {
      b.setAttribute('aria-pressed', i >= index.get(b.dataset.first) && i <= index.get(b.dataset.last));
    }
    prev.disabled = i === 0;
    next.disabled = i === last;

    track.setAttribute('aria-valuenow', i + 1);
    track.setAttribute('aria-valuetext', `${m.date}: ${m.title}`);

    cm.n.textContent = `${i + 1} of ${moments.length}`;
    cm.date.textContent = m.date;
    cm.who.textContent = (names[m.side] || '') + (m.ruling ? ` · ${m.ruling}` : '');
    cm.who.dataset.side = m.side;
    cm.title.textContent = m.title;
    cm.body.innerHTML = m.body;
    roomLine(i, m);
    cm.link.href = `${src}#${m.id}`;

    for (const area of areas) {
      area.classList.toggle('is-acting', i >= opens && area.dataset.area === m.side);
    }

    seatRoom(i);
  }

  /* ── the bar ──
     Drawn once, and again only when its width has changed, which is the
     one thing the spacing of the year labels depends on. */
  function build() {
    const width = ticks.clientWidth || 1;
    if (width === spacedFor) return;
    spacedFor = width;

    const last = moments.length - 1;
    const years = [];
    let html = '';
    moments.forEach((m, i) => {
      const x = last ? i / last * 100 : 50;
      html += `<span class="ct-tick ct-tick-${m.side}${m.key ? ' is-key' : ''}` +
              `${i < opens ? ' is-before' : ''}${kindOf(i) === 'court' ? ' is-court' : ''}` +
              `" style="left:${x}%"></span>`;

      /* A year is written where it begins. Two that begin within a
         label's width of each other cannot both be read, so the earlier
         one gives way: it is the one with the fewest entries under it. */
      const y = m.date.match(/\b(19|20)\d\d\b/)?.[0];
      if (y && years.at(-1)?.y !== y) {
        if (years.length && (x - years.at(-1).x) / 100 * width < 36) years.pop();
        years.push({ y, x });
      }
    });
    for (const { y, x } of years) {
      html += `<span class="ct-year${x > 90 ? ' ct-year-end' : ''}" style="left:${x}%">${y}</span>`;
    }
    ticks.innerHTML = html;
    ticks.append(line);       /* inside the same inset box as the ticks */
    track.setAttribute('aria-valuemax', moments.length);
  }

  function nearest(clientX) {
    const r = ticks.getBoundingClientRect();
    const t = (clientX - r.left) / r.width;
    return Math.round(Math.max(0, Math.min(1, t)) * (moments.length - 1));
  }

  function controls() {
    prev.addEventListener('click', () => show(now - 1));
    next.addEventListener('click', () => show(now + 1));
    for (const b of stretches) b.addEventListener('click', () => show(index.get(b.dataset.first)));

    track.addEventListener('keydown', (e) => {
      let to = null;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') to = now - 1;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') to = now + 1;
      else if (e.key === 'PageDown') to = now - 5;
      else if (e.key === 'PageUp') to = now + 5;
      else if (e.key === 'Home') to = 0;
      else if (e.key === 'End') to = moments.length - 1;
      if (to === null) return;
      e.preventDefault();
      show(to);
    });

    let dragging = false;
    track.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      endTour();
      dragging = true;
      bar.classList.add('is-dragging');
      track.setPointerCapture(e.pointerId);
      show(nearest(e.clientX));
    });
    track.addEventListener('pointermove', (e) => {
      if (dragging) show(nearest(e.clientX));
    });
    const stop = () => {
      dragging = false;
      bar.classList.remove('is-dragging');
    };
    track.addEventListener('pointerup', stop);
    track.addEventListener('pointercancel', stop);

    /* The year labels are spaced for a width, so a new width respaces
       them. A resize that leaves the width alone, which is what a phone
       sends every time its address bar slides away, redraws nothing. */
    window.addEventListener('resize', build);
  }

  /* ── the first few seconds ──
     The line goes to two moments picked at random and then back to
     where the room opens, which is where it stood to begin with. Both
     are moments with somebody in the room. Most of the bar is steps
     taken on paper, and a line left to land anywhere mostly lands on
     those, and shows the reader an empty room twice. Only a room that
     nobody is recorded in at any other moment is toured the old way,
     through any two moments at all.

     Each stop is far enough from the one before, and the second far
     enough from the start, that all three moves cross a good part of
     the bar: a line that shifts by one tick has not been seen to move.
     Far enough is a quarter of the bar. The days of a trial sit closer
     together than that, so where nothing is a quarter away it is
     halved, and halved again, until something is.

     It waits until the bar is on the screen, since a demonstration
     nobody is looking at is only the room changing behind their back.
     The reader taking over ends it where it stands: a press on anything
     in the view, a key while the focus is in it, or a hand on the line.
     Putting a finger down does not, because that is also how a phone is
     scrolled. A reader who has asked for less motion is not shown it at
     all. */
  function endTour() {
    if (!touring) return;
    touring = false;
    clearTimeout(tourTimer);
    tourWatch?.disconnect();
    tourWatch = null;
    bar.classList.remove('is-touring');
  }

  root.addEventListener('click', endTour, true);
  root.addEventListener('keydown', endTour, true);

  function tour() {
    const last = moments.length - 1;
    if (last < 3 || still.matches) return;

    const every = moments.map((m, i) => i);
    const full = every.filter((i) => i !== opens && peopled(i));
    const pool = full.length ? full : every;

    /* At its last halving the gap is one, which asks only that the
       stop is not a moment the line is already coming from. A room
       with a single sitting has no second stop, and is not given one. */
    const pick = (...from) => {
      for (let gap = Math.max(2, Math.round(last / 4)); gap; gap >>= 1) {
        const ok = pool.filter((i) => from.every((a) => Math.abs(i - a) >= gap));
        if (ok.length) return ok[Math.floor(Math.random() * ok.length)];
      }
      return -1;
    };
    const first = pick(opens);
    const stops = [first, pick(first, opens), opens].filter((i) => i >= 0);

    const hop = () => {
      show(stops.shift());
      /* After the last one, long enough for the line to finish its way
         back before it is given its own speed again. */
      tourTimer = setTimeout(stops.length ? hop : endTour, stops.length ? 1250 : 700);
    };

    const begin = () => {
      bar.classList.add('is-touring');
      tourTimer = setTimeout(hop, 700);
    };

    touring = true;
    tourWatch = new IntersectionObserver((seen) => {
      if (!seen.at(-1).isIntersecting) return;
      tourWatch.disconnect();
      tourWatch = null;
      begin();
    }, { threshold: 0.5 });
    tourWatch.observe(bar);
  }

  let page;
  try {
    const res = await fetch(src);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    page = await res.text();
  } catch {
    return;       /* the page stays a plan and two lists */
  }

  read(new DOMParser().parseFromString(page, 'text/html'));
  if (!moments.length) return;

  readSittings();

  opens = index.get(root.dataset.opens) ?? 0;

  /* Each person's row gets a line saying which of the three they are
     at this moment. Made once, here, and rewritten as the line moves. */
  for (const row of rows) {
    const st = document.createElement('p');
    st.className = 'cr-status';
    row.prepend(st);
    statusLine.set(row, st);
  }

  /* Shown before it is built, because the year labels are spaced by
     the bar's measured width. */
  bar.hidden = false;
  if (switches) switches.hidden = false;
  panel.hidden = false;
  if (legend) legend.hidden = false;
  if (days) days.hidden = true;     /* each day now shows under its own moment */
  build();
  controls();

  /* Start where the room first has anyone in it. A reader can step
     back into the empty part; they should not have to step through
     it to find out what this view does. */
  show(opens);
  tour();
})();

/* ── corrections ──
   Posts to the same intake service as the Preside by Side suggestion form,
   on its own route. The gates that matter are all server-side: the cooldown
   below is only there to stop a double-click becoming two rows, and curl
   ignores it entirely.

   Which case the correction is about comes from data-case on <body>, so the
   form itself carries no case-specific markup and a new case page needs no
   new script. The slug is only a claim until the service checks it: the
   route rejects anything not on its own allowlist, which is what decides
   the title the correction arrives under. Sending it here rather than
   asking the reader keeps another control off a form that already has
   four. The alias is optional and goes only to Key; a page shows it
   when Key writes it into a credit by hand (see "reader credits").

   A form with no action is not inert. Left to itself it submits to its own
   page's address, with everything the reader typed in the query string. So
   the Send button ships disabled, which stops a press and the Enter key
   alike, and this turns it on. With no JavaScript the form says it cannot
   send, and sends nothing. */

(() => {
  const form = document.getElementById('fix-form');
  if (!form) return;

  const CASE = document.body.dataset.case || '';
  if (!CASE) return;          /* no case, nothing to file a correction against */

  const ENDPOINT = '/api/suggest/case';
  const COOLDOWN_MS = 4000;

  const status = document.getElementById('fix-status');
  const send = form.querySelector('.fix-send');
  const detail = form.querySelector('[name="detail"]');
  const source = form.querySelector('[name="source"]');
  let last = 0;

  function say(text, kind) {
    status.textContent = text;
    status.classList.remove('is-error', 'is-success');
    if (kind) status.classList.add(`is-${kind}`);
  }

  /* "example.com/x" is a link with the scheme left off, not a typo. Say so
     rather than refusing it after the round trip. */
  const bareDomain = (v) => /^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*\.[a-z]{2,}(\/.*)?$/i.test(v);

  source.addEventListener('input', () => {
    const v = source.value.trim();
    const bad = v !== '' && !/^https?:\/\//i.test(v);
    source.classList.toggle('is-invalid', bad);
    if (bad) say(bareDomain(v) ? 'Add https:// to the link, or clear it.' : 'That link needs to start with http:// or https://', 'error');
    else if (status.classList.contains('is-error')) say('', null);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    if (source.classList.contains('is-invalid')) return;

    const now = Date.now();
    if (now - last < COOLDOWN_MS) return;

    const data = new FormData(form);
    const field = (name) => String(data.get(name) ?? '');

    /* Honeypot. Accept and discard, so a bot never learns it was caught. */
    if (field('website').trim() !== '') {
      say('Sent. Thank you.', 'success');
      form.reset();
      return;
    }

    const body = {
      case: CASE,
      kind: field('kind'),
      detail: field('detail').trim(),
      source: field('source').trim(),
      alias: field('alias').trim(),
      website: ''
    };

    if (!body.detail) {
      say('Tell me what to look at first.', 'error');
      detail.focus();
      return;
    }

    last = now;
    send.disabled = true;
    const label = send.textContent;
    send.textContent = 'Sending…';
    say('', null);

    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) {
        /* Surface the service's own message when it has one, so the reader
           can fix the thing rather than guess. */
        const reply = await res.json().catch(() => null);
        throw new Error(reply?.error || `HTTP ${res.status}`);
      }
      say('Sent. I read all of these.', 'success');
      form.reset();
      source.classList.remove('is-invalid');
    } catch (err) {
      /* A request that never reached the service fails with a TypeError
         in the browser's own words ("Failed to fetch", "Load failed"),
         which say nothing to a reader. Only the service's are passed on. */
      say(err instanceof TypeError ? 'Could not send — try again in a moment.'
                                   : `Could not send — ${err.message}`, 'error');
      last = 0;
    } finally {
      send.disabled = false;
      send.textContent = label;
    }
  });

  send.disabled = false;
})();

/* ── the shelf, for a reader with nothing to point with ──
   A volume's plate comes up when the volume is pointed at, and the plate
   is the only place the hub describes a case. A finger cannot point. It
   can only press, and a press on a link is a visit. So the first tap on
   a volume picks it, which stands its plate up and leaves the reader
   where they are, and a second tap, on the volume or on the plate, goes
   through. The plate is inside its volume's link, so the second tap needs
   nothing from this file.

   A mouse click goes through at once, as it always did, and so does the
   Enter key: both have already had the plate, from the hover or from the
   focus ring. Where the browser says what made the click that is what is
   asked, and where it does not, whether the screen can hover at all.

   A volume nobody has written yet is not a link. It is picked the same
   way and there is nothing to go through to.

   With no JavaScript every volume is a plain link and the first tap
   goes through.

   The hub has two shelves since Dec 15, 2026, so every rail is listened
   to, and one volume is picked across all of them: picking one on the
   second shelf puts back the one picked on the first. */

(() => {
  const rails = document.querySelectorAll('.shelf-rail');
  if (!rails.length) return;

  const noHover = window.matchMedia('(hover: none)');
  let picked = null;

  for (const rail of rails) rail.addEventListener('click', (e) => {
    const bk = e.target.closest?.('.bk');
    if (!bk || bk === picked) return;
    if (e.detail === 0) return;          /* the keyboard made this click */

    const finger = e.pointerType ? e.pointerType === 'touch' : noHover.matches;
    if (!finger) return;

    picked?.classList.remove('is-picked');
    picked = bk;
    bk.classList.add('is-picked');
    e.preventDefault();
  });
})();


/* ── the best seller ──
   The hub shows one volume face out, and the server says which: a small
   file with the folder of the case that has had the most visits (see the
   note over .best in the hub, and server/best_seller.py). The page has
   one written in, so a missing file, or a case with no covered volume on
   the shelves, leaves that one standing. Everything the front needs is on
   the case's own volume: its name, its link, and the cover-<case> class
   that names its drawing.

   The stand is in one of two states, and the page can see which. Until
   the server has answered, one way or the other, it is asking, and the
   stylesheet keeps the book back. After that it is settled for good. */

(() => {
  const best = document.querySelector('.best[data-from]');
  if (!best) return;

  const cover = (el) => [...el.classList].find((c) => c.startsWith('cover-'));

  const stand = (folder) => {
    const href = `/case-chronicle/${folder}/`;
    const volume = [...document.querySelectorAll('.shelf-rail a.bk')].find((bk) => bk.getAttribute('href') === href);
    if (!volume || !cover(volume)) return;

    const book = best.querySelector('.best-book');
    book.classList.replace(cover(book), cover(volume));
    book.setAttribute('href', href);
    book.querySelector('.fc-name').innerHTML = volume.querySelector('.bk-plate-n').innerHTML;
  };

  fetch(best.dataset.from, { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .then((said) => { if (said) stand(said.case); })
    .catch(() => {})
    .finally(() => { best.dataset.settled = ''; });
})();


/* ── the lamp ──
   A brass wall lamp on the hub, on each case's own page and on a
   case's quiz. Its chain switches the whole Chronicle between Daylight
   and Midnight, and the choice is kept for every page of the Chronicle
   (see "The light levels and the lamp" in chronicle.css).

   The head of each page that takes part sets data-lamp, and
   data-light="1" for Midnight, before the page is drawn. This block
   hangs the lamp where a page has a .lamp-mount, throws its light, and
   keeps open tabs in step with one another. */

(() => {
  const root = document.documentElement;
  if (!root.hasAttribute('data-lamp')) return;

  /* The two levels, by the number stored and set as data-light: 5 is
     Daylight (no data-light at all), 1 is Midnight. There were three
     between, taken out: one left in storage is read as the nearer end,
     Late afternoon (4) as Daylight, Twilight (3) and Dusk (2) as
     Midnight, and stored that way. */
  const KEY = 'cc-light';
  const TOP = 5;
  const NIGHT_LEVEL = 1;
  const NAMES = { 5: 'Daylight', 1: 'Midnight' };
  const next = (v) => (v === TOP ? NIGHT_LEVEL : TOP);

  const read = () => {
    try {
      const raw = localStorage.getItem(KEY);
      const v = /^[1-3]$/.test(raw) ? NIGHT_LEVEL : TOP;
      if (raw !== null && raw !== String(v)) localStorage.setItem(KEY, String(v));
      return v;
    } catch (e) { return TOP; }
  };

  /* The bar's mark has a night drawing. CSS swaps it where it can; this
     is for the browsers that will not put content: on an <img>. */
  const mark = document.querySelector('.nav-mark img');
  const DAY_MARK = mark ? mark.getAttribute('src') : '';
  const NIGHT_MARK = DAY_MARK.includes('/mark.svg') ? DAY_MARK.replace('/mark.svg', '/mark-night.svg') : '';

  /* The level is one value, and show() is the only way it changes: it
     sets data-light, the mark and every lamp's name together, and does
     nothing if the level is already showing. 0 is "nothing shown yet". */
  const lamps = [];
  let level = 0;
  let fadeT = 0;

  const show = (to, fade) => {
    if (to === level) return;
    if (fade) {
      root.classList.add('lamp-fade');
      clearTimeout(fadeT);
      fadeT = setTimeout(() => root.classList.remove('lamp-fade'), 850);
    }
    level = to;
    if (to === TOP) delete root.dataset.light;
    else root.dataset.light = String(to);
    if (NIGHT_MARK) {
      const src = to === NIGHT_LEVEL ? NIGHT_MARK : DAY_MARK;
      if (mark.getAttribute('src') !== src) mark.setAttribute('src', src);
    }
    lamps.forEach((l) => l.name());
  };

  /* The head script has already set whatever was stored; this squares
     it with what read() makes of it. */
  show(read(), false);

  /* Another tab pulled the chain, or cleared storage: follow it. */
  addEventListener('storage', (e) => {
    if (e.key === KEY || e.key === null) show(read(), true);
  });

  /* A page brought back by Back or Forward is the page as it was left,
     and may have missed a pull made on another page: catch it up. */
  addEventListener('pageshow', (e) => { if (e.persisted) show(read(), false); });

  const mounts = [...document.querySelectorAll('.lamp-mount')];
  if (!mounts.length) return;

  const chainSvg =
    '<svg class="lamp-chain-art" viewBox="0 0 34 80" aria-hidden="true" focusable="false"><g class="lamp-chain">' +
    Array.from({ length: 17 }, (_, i) => `<circle cx="17" cy="${2 + i * 4}" r="1.45"/>`).join('') +
    '</g><circle class="lamp-bob" cx="17" cy="72.5" r="4.6"/>' +
    '<path d="M14.6 71.6a2.8 2.8 0 0 1 2.2-2" fill="none" stroke="#fff6dc" stroke-opacity=".6" stroke-width=".9" stroke-linecap="round"/></svg>';

  /* Drawn on a 150 by 150 box: the wall plate at the right, the arm out
     of it, the linen shade, its trim, and the light out of its
     foot. The bulb is at (68, 101), where the light is thrown from. */
  const artSvg = (n) =>
    '<svg class="lamp-art" viewBox="0 0 150 150" aria-hidden="true" focusable="false"><defs>' +
      `<linearGradient id="lamp-brass${n}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7a5626"/><stop offset=".45" stop-color="#d5ad62"/><stop offset=".7" stop-color="#a77b3a"/><stop offset="1" stop-color="#6a4a20"/></linearGradient>` +
      `<linearGradient id="lamp-linen${n}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="var(--shade-lo)"/><stop offset=".5" stop-color="var(--shade-hi)"/><stop offset="1" stop-color="var(--shade-lo)"/></linearGradient>` +
      `<radialGradient id="lamp-lit${n}" cx=".5" cy="1" r=".9"><stop offset="0" stop-color="#fff3cf"/><stop offset=".55" stop-color="#ffd58e" stop-opacity=".55"/><stop offset="1" stop-color="#ffc56e" stop-opacity="0"/></radialGradient>` +
      (n === 0 ? '<linearGradient id="lamp-glass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--bob-hi)"/><stop offset=".45" style="stop-color:var(--bob-mid)"/><stop offset="1" style="stop-color:var(--bob-lo)"/></linearGradient>' : '') +
    '</defs>' +
    `<rect x="128" y="6" width="15" height="62" rx="6" fill="url(#lamp-brass${n})" stroke="#4d3615" stroke-width=".8"/>` +
    '<rect x="131.5" y="22" width="8" height="30" rx="3" fill="var(--enamel)" stroke="#4d3615" stroke-width=".6"/>' +
    '<path d="M133 25v24" stroke="var(--trim-hi)" stroke-opacity=".6" stroke-width=".8"/>' +
    '<circle cx="135.5" cy="16" r="1.6" fill="#4d3615"/><circle cx="135.5" cy="58" r="1.6" fill="#4d3615"/>' +
    '<path d="M128 34C110 34 103 19 86 22 75 24 69 31 68 40" fill="none" stroke="#4d3615" stroke-width="5.4" stroke-linecap="round"/>' +
    `<path d="M128 34C110 34 103 19 86 22 75 24 69 31 68 40" fill="none" stroke="url(#lamp-brass${n})" stroke-width="3.4" stroke-linecap="round"/>` +
    '<rect x="61" y="38" width="14" height="7" rx="1.5" fill="var(--enamel)" stroke="#4d3615" stroke-width=".7"/>' +
    `<path d="M53 45H83L107 96Q68 104 29 96Z" fill="url(#lamp-linen${n})" stroke="var(--shade-edge)" stroke-width=".9"/>` +
    `<path d="M53 45H83L107 96Q68 104 29 96Z" fill="url(#lamp-lit${n})" style="opacity:calc(var(--lamp-on) * .85)"/>` +
    '<g stroke="var(--shade-edge)" stroke-opacity=".38" stroke-width=".7"><path d="M57 45 37 97.6M61 45 46 99.2M65 45 55 100.3M68 45V100.8M71 45 81 100.3M75 45 90 99.2M79 45 99 97.6"/></g>' +
    '<path d="M53 45.5H83" stroke="var(--trim)" stroke-width="3"/>' +
    '<path d="M54 44.6H82" stroke="var(--trim-hi)" stroke-opacity=".7" stroke-width=".7"/>' +
    '<path d="M29.5 95Q68 103 106.5 95" fill="none" stroke="var(--trim)" stroke-width="3.6"/>' +
    '<path d="M30 93.6Q68 101.6 106 93.6" fill="none" stroke="var(--trim-hi)" stroke-opacity=".6" stroke-width=".7"/>' +
    '<ellipse cx="68" cy="100" rx="34" ry="5.5" fill="#fff0c4" style="opacity:calc(var(--lamp-on) * .9)"/>' +
    '</svg>';

  /* On a phone the lamp is too big for its corner, so the button shows
     a bulb instead of the chain (chronicle.css swaps them): its glass is
     lit as the shade is, brass at its foot. Drawn on 24 by 32. */
  const bulbSvg =
    '<svg class="lamp-bulb" viewBox="0 0 24 32" aria-hidden="true" focusable="false">' +
    '<path class="lamp-bulb-glass" d="M12 2.5C6.5 2.5 3 6.6 3 11.3c0 3.4 1.8 5.5 3.4 7.3 1.1 1.3 1.6 2.5 1.6 3.9h8c0-1.4.5-2.6 1.6-3.9 1.6-1.8 3.4-3.9 3.4-7.3 0-4.7-3.5-8.8-9-8.8z"/>' +
    '<path class="lamp-bulb-lit" d="M12 2.5C6.5 2.5 3 6.6 3 11.3c0 3.4 1.8 5.5 3.4 7.3 1.1 1.3 1.6 2.5 1.6 3.9h8c0-1.4.5-2.6 1.6-3.9 1.6-1.8 3.4-3.9 3.4-7.3 0-4.7-3.5-8.8-9-8.8z"/>' +
    '<path class="lamp-bulb-wire" d="M10 22.3v-6.6l-1.6-2.4M14 22.3v-6.6l1.6-2.4M8.4 13.3q1.2 1.6 2.4 0t2.4 0 2.4 0"/>' +
    '<rect class="lamp-bulb-base" x="7.6" y="22.3" width="8.8" height="6" rx="1.2"/>' +
    '<path class="lamp-bulb-thread" d="M7.8 24.3h8.4M7.8 26.3h8.4"/>' +
    '<path class="lamp-bulb-base" d="M10 28.3h4l-.8 2.2h-2.4z"/>' +
    '</svg>';

  const BULB_X = 68 / 150;
  const BULB_Y = 101 / 150;

  mounts.forEach((mount, n) => {
    const lamp = document.createElement('div');
    lamp.className = 'lamp';
    lamp.innerHTML = artSvg(n) +
      '<button class="lamp-pull" type="button">' + chainSvg + bulbSvg + '</button>' +
      '<span class="lamp-say" role="status"></span>';
    mount.appendChild(lamp);

    const btn = lamp.querySelector('.lamp-pull');
    const say = lamp.querySelector('.lamp-say');

    const entry = {
      art: lamp.querySelector('.lamp-art'),
      bulb: lamp.querySelector('.lamp-bulb'),
      name() {
        btn.setAttribute('aria-label', `Lamp: ${NAMES[level]}. Pull for ${NAMES[next(level)]}.`);
      }
    };
    entry.name();
    lamps.push(entry);

    /* The chain's motion. .is-pulled tugs it (shakes the bulb on a
       phone); a mouse resting on it sways it (CSS). The class comes off
       once the tug is over and the pointer has gone, whichever is later:
       taken off under the pointer, it would hand the chain straight to
       the sway, and every pull would end in a second swing. */
    const tugging = () => btn.getAnimations({ subtree: true })
      .some((a) => a.animationName !== 'lamp-sway' && a.playState !== 'finished');
    const settle = () => {
      if (!btn.matches(':hover') && !tugging()) btn.classList.remove('is-pulled');
    };
    btn.addEventListener('animationend', settle);
    btn.addEventListener('pointerleave', settle);

    btn.addEventListener('click', () => {
      /* Restart the tug first, while the reflow it needs is cheap: after
         the level changes it would restyle the whole page then and there. */
      btn.classList.remove('is-pulled');
      void btn.offsetWidth;
      btn.classList.add('is-pulled');

      const to = next(level);
      try { localStorage.setItem(KEY, String(to)); } catch (e) { /* kept for this page only */ }
      show(to, true);
      say.textContent = NAMES[to];
    });
  });

  /* The light. One layer for the page, thrown from the first lamp. */
  const light = document.createElement('div');
  light.className = 'lamp-light';
  light.setAttribute('aria-hidden', 'true');
  document.body.appendChild(light);

  /* Thrown from the lamp's bulb, or on a phone from the bulb button's
     glass, whichever is showing.
     The position is set on the light layer, the one thing that uses it:
     set on <html> it restyled the whole page on every frame of a scroll.
     And only when it has moved, so a lamp parked off the top costs
     nothing. */
  const { art, bulb } = lamps[0];
  let queued = false;
  let lx = '';
  let ly = '';
  const place = () => {
    queued = false;
    const big = art.getClientRects().length > 0;
    const r = (big ? art : bulb).getBoundingClientRect();
    const x = (r.left + r.width * (big ? BULB_X : 0.5)).toFixed(1) + 'px';
    const y = Math.max(r.top + r.height * (big ? BULB_Y : 0.36), -90).toFixed(1) + 'px';
    if (x !== lx) light.style.setProperty('--lx', lx = x);
    if (y !== ly) light.style.setProperty('--ly', ly = y);
  };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(place); } };
  addEventListener('scroll', queue, { passive: true });
  addEventListener('resize', queue);
  new ResizeObserver(queue).observe(document.body);
  place();
})();
