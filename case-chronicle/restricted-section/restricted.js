/* ═══════════════════════════════════════════════
   restricted.js
   frontendneeded.com/case-chronicle/restricted-section/

   The shelf's one script. The room works without it. What it adds is in
   the paragraph over the shelf, for anyone who takes hold of it: it is
   the homepage's trick with the letters, done with pointer events so a
   finger can do it as well as a mouse.

   Nothing here is a secret or keeps one. What is behind it is kept by
   the review service (../review/server/), which asks for a password.
   ═══════════════════════════════════════════════ */

(() => {
  'use strict';

  const SIGN_IN = '/case-chronicle/review/login';

  /* The words, and the letter that comes out of each, in the order they
     are set down. If the paragraph is ever reworded without one of them
     there is nothing to find, and this does nothing. */
  const WORDS = [['back', 'k'], ['came', 'e'], ['you', 'y']];

  const stacks = document.querySelector('.rs-stacks');
  const line = stacks?.querySelector('.plate-rest');
  const lamp = stacks?.querySelector('.rs-lamp svg');
  if (!line || !lamp) return;

  const said = line.textContent;
  const letters = WORDS.map(([word, letter]) => ({ word, letter, at: said.search(new RegExp(`\\b${word}\\b`)) }));
  if (letters.some((l) => l.at < 0)) return;

  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const sleep = (ms) => new Promise((done) => { setTimeout(done, still.matches ? 0 : ms); });
  const make = (tag, cls, text = '') => {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  };
  /* Animate, and be done when it is, or when it should have been: a page
     in the background never finishes one, and one called off never does. */
  const run = (el, frames, ms, easing = 'cubic-bezier(0.22, 1, 0.36, 1)') => {
    const a = el.animate(frames, { duration: still.matches ? 0 : ms, easing, fill: 'both' });
    return { a, over: Promise.race([a.finished.catch(() => {}), sleep(ms + 80)]) };
  };

  /* ── a letter ──
     Each is always in exactly one of these states, kept in l.is, and
     move() is the only thing that changes it:

       home        in its word
       held        in the hand
       returning   let go somewhere else, and on its way back to its word
       landing     let go about the lantern, and on its way to its place
       set         in its place

     home > held > landing > set, or held > returning > home, and one that
     is returning can be caught again. The state is written on the letter
     and on its place as data-is, and all that shows follows from that in
     the stylesheet. The lantern's step is how many are set. */
  const NEXT = {
    home: ['held'], held: ['landing', 'returning'], returning: ['home', 'held'], landing: ['set'], set: [],
  };

  function move(l, to) {
    if (!NEXT[l.is].includes(to)) return false;
    l.is = to;
    l.loose.dataset.is = to;
    l.slot.dataset.is = to;
    if (to === 'home' || to === 'set') { l.tile.remove(); l.tile = null; }
    if (to === 'set') {
      stacks.dataset.lit = letters.filter((x) => x.is === 'set').length;
      if (letters.every((x) => x.is === 'set')) open();       // once: nothing leaves set
    }
    return true;
  }

  /* The paragraph again, with its three letters loose in it. */
  const spelled = ({ word, letter }) => {
    const box = make('span', 'rs-w');
    const i = word.indexOf(letter);
    const loose = make('span', 'rs-l', letter);
    box.append(word.slice(0, i), loose, word.slice(i + 1));
    return { box, loose };
  };
  const loosened = document.createDocumentFragment();
  const slots = make('div', 'rs-slots');
  slots.setAttribute('aria-hidden', 'true');
  let from = 0;
  for (const l of [...letters].sort((a, b) => a.at - b.at)) {
    Object.assign(l, spelled(l), { is: 'home', tile: null, grip: null, flight: null });
    loosened.append(said.slice(from, l.at), l.box);
    from = l.at + l.word.length;
  }
  loosened.append(said.slice(from));
  line.replaceChildren(loosened);
  for (const l of letters) {
    l.slot = make('span', 'rs-slot', l.letter);
    for (const el of [l.loose, l.slot]) el.dataset.is = l.is;
    slots.append(l.slot);
  }

  /* ── the hand ──
     The drag is followed from the window and not from the letter, and it
     is over when the button is seen to be up, however that is learned.
     The release itself can go missing: a trackpad gesture or a pop-up of
     the system's takes it, and the page only finds out at the next move. */

  const held = () => letters.find((l) => l.is === 'held');

  /* Anywhere about the lantern will do, as anywhere down the right-hand
     side does on the homepage. */
  function near({ x, y }) {
    const a = lamp.getBoundingClientRect();
    const b = slots.getBoundingClientRect();
    const room = innerWidth < 700 ? 30 : 56;
    return x > Math.min(a.left, b.left) - room && x < Math.max(a.right, b.right) + room
      && y > a.top - room && y < b.bottom + room;
  }

  function lift(l, e) {
    if (held() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (!move(l, 'held')) return;
    if (!slots.isConnected) {                 // the first one: put out the places, and the light to come
      const glow = make('div', 'rs-glow');
      glow.setAttribute('aria-hidden', 'true');
      stacks.querySelector('.rs-light').after(glow);
      stacks.querySelector('.rs-lamp').after(slots);
    }
    l.flight?.cancel();                       // caught on its way back
    l.flight = null;
    if (!l.tile) { l.tile = make('span', 'rs-chip', l.letter); document.body.append(l.tile); }
    /* Under a finger it would not be seen, so there it rides above it. */
    l.grip = { id: e.pointerId, up: e.pointerType === 'touch' ? 44 : 0, x: 0, y: 0 };
    try { l.loose.setPointerCapture(e.pointerId); } catch { /* let go already */ }
    follow(e);
  }

  function follow(e) {
    const l = held();
    if (!l || e.pointerId !== l.grip.id) return;
    l.grip.x = e.clientX;
    l.grip.y = e.clientY - l.grip.up;
    if (e.type === 'pointermove' && e.pointerType === 'mouse' && !(e.buttons & 1)) { letGo(); return; }
    const over = near(l.grip);                // read before writing, so the page is laid out once a move
    slots.classList.toggle('is-near', over);
    l.tile.style.translate = `${l.grip.x}px ${l.grip.y}px`;
  }

  async function letGo() {
    const l = held();
    if (!l) return;
    const { x, y } = l.grip;
    const landing = near(l.grip);
    slots.classList.remove('is-near');
    move(l, landing ? 'landing' : 'returning');
    const to = (landing ? l.slot : l.loose).getBoundingClientRect();
    const flight = run(l.tile, [{ translate: `${x}px ${y}px` },
      { translate: `${to.left + to.width / 2}px ${to.top + to.height / 2}px`, opacity: landing ? 0.4 : 1 }], 240);
    l.flight = flight.a;
    await flight.over;
    if (l.flight === flight.a) move(l, landing ? 'set' : 'home');       // unless it was caught
  }

  const isHeld = (e) => held()?.grip.id === e.pointerId;
  addEventListener('pointermove', follow, true);
  addEventListener('pointerup', (e) => { if (isHeld(e)) { follow(e); letGo(); } }, true);
  addEventListener('pointercancel', (e) => { if (isHeld(e)) letGo(); }, true);    // where it was last seen

  for (const l of letters) {
    l.loose.addEventListener('pointerdown', (e) => lift(l, e));
    /* Taking hold of one never selects text, scrolls the page or brings up
       an iPhone's magnifier. Selecting across one still copies it. */
    for (const kind of ['mousedown', 'touchstart', 'dragstart']) {
      l.loose.addEventListener(kind, (e) => { if (l.is !== 'set') e.preventDefault(); }, { passive: false });
    }
  }

  /* ── what they open ── */

  async function open() {
    await sleep(500);
    stacks.classList.add('is-open');       // the paragraph goes dark, but for the three words
    line.setAttribute('aria-hidden', 'true');
    await sleep(650);

    /* The words stand in the paragraph as back, you, came. They come
       together here in the order their letters were asked for, over the
       paragraph's own box, so whatever its width they start where it did. */
    const over = make('div', 'rs-over');
    line.replaceWith(over);
    const login = make('div', 'rs-login');
    const phrase = make('p', 'rs-phrase');
    const words = letters.map((l) => ({ l, el: spelled(l).box }));
    words.forEach(({ el }, i) => phrase.append(i ? ' ' : '', el));
    const form = make('form', 'rs-form');
    form.innerHTML = `
      <input type="text" name="username" autocomplete="username" value="case-chronicle" hidden>
      <input class="rs-password" type="password" autocomplete="current-password" aria-label="Password"
        placeholder="Password" maxlength="1024" enterkeyhint="go">
      <button type="submit">Sign in</button>
      <p class="rs-said" role="status"></p>`;
    login.append(phrase, form);
    over.append(line, login);

    const middle = (r) => [r.left + r.width / 2, r.top + r.height / 2];
    const size = (el) => parseFloat(getComputedStyle(el).fontSize);
    const paths = words.map(({ l, el }) => {             // every reading first, then every change
      const [ax, ay] = middle(l.box.getBoundingClientRect());
      const [bx, by] = middle(el.getBoundingClientRect());
      return [{ translate: `${ax - bx}px ${ay - by}px`, scale: size(l.box) / size(el), opacity: 0.2 },
        { opacity: 1, offset: 0.35 },
        { translate: '0 0', scale: 1, opacity: 1 }];
    });
    await Promise.all(words.map(({ l, el }, i) => {
      l.box.classList.add('is-gone');
      return run(el, paths[i], 1100, 'cubic-bezier(0.5, 0, 0.15, 1)').over;
    }));
    form.classList.add('is-shown');
    signIn(form);
  }

  function signIn(form) {
    const password = form.querySelector('.rs-password');
    const note = form.querySelector('.rs-said');
    let asking = false;                    // from pressing Sign in until the answer, and for good once it is yes
    password.focus({ preventScroll: true });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (asking || !password.value) return;
      asking = true;
      note.textContent = 'Signing in…';
      let r = null;
      let next = null;
      try {
        r = await fetch(SIGN_IN, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: password.value }),
        });
        if (r.ok) ({ next } = await r.json());
      } catch { /* offline, or the service is down: said below */ }
      if (next) { location.href = next; return; }
      asking = false;
      note.textContent = r?.status === 401 ? 'That isn’t the password.'
        : r?.status === 429 ? 'Too many wrong tries. Wait fifteen minutes, then try again.'
          : 'The sign-in isn’t answering right now.';
      password.select();
    });
  }

  /* Coming back with the back button finds the room as it was first found. */
  addEventListener('pageshow', (e) => { if (e.persisted && letters.some((l) => l.is !== 'home')) location.reload(); });
})();
