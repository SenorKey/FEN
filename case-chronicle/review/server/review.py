"""Case Chronicle review: the dev version of a case's pages, for its owner.

Signed out, there is nothing here. Every address sends the visitor to the
Restricted Section, and the way in from there is the reader's to find. Signed
in, a case's pages come up just as they are on the site at that moment, with
the suggestions for them drawn on, and each one can be approved, reworded or
passed over.

    POST /login               {password}   signs this browser in
    POST /logout                           signs it out
    GET  /                                 the cases, or the list if there is one
    GET  /<case>/list/                     every suggestion for a case
    GET  /<case>/ and /<case>/<view>/      a page as it is now, marked up
    GET  /<case>/suggestions.js            what the list and the marks read
    GET  /<case>/picks                     what has been decided so far
    PUT  /<case>/picks        {changes}    approvals, wording and passes
    GET  /static/...                       review.css and review.js

Approving a suggestion changes nothing on the site. It is kept here until the
change is made in the repo and deployed the usual way; once the page says the
new words, the suggestion shows as applied by itself.

A case is here as soon as it has a file of suggestions; nothing in this folder
names one. Three things this needs are not in the repo, which is public: the password's
hash and the cookie key (CONFIG_FILE, see config.env.example), the suggestions
(one JSON file for each case in REVIEW_DATA) and the approvals (REVIEW_DB).

    python3 review.py write-config FILE  asks for a password, writes the config
    python3 review.py picks <case>       what is approved and not applied yet
    python3 review.py check [<case>]     suggestions the pages no longer have
    python3 review.py dev                the whole thing on this machine
"""

import datetime
import getpass
import hashlib
import hmac
import html
import json
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
from collections import Counter, deque
from contextlib import contextmanager

import marks

try:
    from flask import Flask, abort, jsonify, redirect, request, send_from_directory, session
    from werkzeug.security import check_password_hash, generate_password_hash
except ImportError:         # `picks` and `check` run without it
    Flask = None


HERE = os.path.dirname(os.path.abspath(__file__))


def load_env_file(path):
    """Minimal KEY=VALUE loader. Values may be quoted; comments start with #."""
    if not path or not os.path.exists(path):
        return
    with open(path) as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, val = line.split('=', 1)
            os.environ.setdefault(key.strip(), val.strip().strip('"').strip("'"))


load_env_file(os.environ.get('CONFIG_FILE'))

PREFIX = '/case-chronicle/review'                 # where Apache puts this service
ROOM = '/case-chronicle/restricted-section/'      # where a signed-out visitor is sent
SITE = os.environ.get('REVIEW_SITE', os.path.abspath(os.path.join(HERE, '..', '..', '..')))
DATA = os.environ.get('REVIEW_DATA', '/var/lib/chronicle-review/suggestions')
DB_PATH = os.environ.get('REVIEW_DB', '/var/lib/chronicle-review/db/review.db')
ALLOWED_ORIGINS = {
    o.strip().rstrip('/')
    for o in os.environ.get('ALLOWED_ORIGIN', 'https://frontendneeded.com').split(',')
    if o.strip()
}
COOKIE_SECURE = os.environ.get('COOKIE_SECURE', '1') != '0'

# A sign-in is for one sitting: the cookie goes when the browser closes, and
# after this long with nothing asked for it no longer counts.
SESSION_HOURS = float(os.environ.get('SESSION_HOURS', '12'))

# Wrong passwords: this many from one address in the window locks that
# address out until the window passes; the global cap does the same for
# everyone at once, so spreading a guess over many addresses gains nothing.
LOGIN_FAILS_PER_IP = int(os.environ.get('LOGIN_FAILS_PER_IP', '5'))
LOGIN_FAILS_GLOBAL = int(os.environ.get('LOGIN_FAILS_GLOBAL', '30'))
LOGIN_WINDOW_SEC = int(os.environ.get('LOGIN_WINDOW_SEC', '900'))

MAX_WORDING = 8000      # letters in a rewording: the longest card is under 2,000
MAX_CHANGES = 400       # in one save

SLUG = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*\Z')

# The five pages every case has: the folder each is in, and its name. The
# key 'sbs' is from when the Argument View was the Side by Side View.
PAGES = {
    'case': ('', 'Case page'),
    'flow': ('flow/', 'TLDR View'),
    'chron': ('chronology/', 'Chronological View'),
    'sbs': ('argument/', 'Argument View'),
    'room': ('courtroom/', 'Courtroom View'),
}
# Parts that are the same on several pages, so one suggestion covers them all.
GROUPS = {'notes': list(PAGES), 'gloss': list(PAGES), 'party': ['case', 'chron']}
SECTIONS = {**{k: v[1] for k, v in PAGES.items()},
            'notes': 'Notes and corrections form', 'gloss': 'Glossary'}
LEVELS = {'high': 'High', 'med': 'Medium', 'low': 'Low'}
KINDS = ('text', 'idea')      # new wording for the page, or a change described


# ── The suggestions ───────────────────────────────────────────────────────

_files = {}         # path: (stamp, case, or None if it has never been readable)


def page_path(slug, key):
    return os.path.join(SITE, 'case-chronicle', slug, PAGES[key][0], 'index.html')


def data_path(slug):
    return os.path.join(DATA, f'{slug}.json')


def stamp(path):
    st = os.stat(path)
    return st.st_mtime_ns, st.st_size


def read_case(path):
    """A case's file, or ValueError saying what is wrong with it. What gets
    past here is safe to draw, so a slip in one case's file is a message
    from `check` and never a broken page."""
    with open(path, encoding='utf-8') as f:
        case = json.load(f)
    if not isinstance(case, dict) or not isinstance(case.get('title'), str) or not case['title']:
        raise ValueError('it has no title')
    if not isinstance(case.get('items'), list) or not case['items']:
        raise ValueError('it has no suggestions')
    if any(len(p) != 3 for p in case.get('patterns', [])):
        raise ValueError('each of its patterns has to be a tag, a heading and what it means')
    seen = set()
    for it in case['items']:
        n = it.get('n') if isinstance(it, dict) else None
        if type(n) is not int or n < 1 or n in seen:
            raise ValueError(f'a suggestion has no number of its own ({n!r})')
        seen.add(n)
        for key, allowed in (('sec', SECTIONS), ('level', LEVELS), ('kind', KINDS)):
            if it.get(key) not in allowed:
                raise ValueError(f'#{n}: {key} is {it.get(key)!r}, not one of {", ".join(allowed)}')
        for key in ('where', 'try', 'why'):
            if not isinstance(it.get(key), str) or not it[key].strip():
                raise ValueError(f'#{n}: it has no {key!r}')
        if not isinstance(it.get('tags'), list) or not isinstance(it.get('spots'), list):
            raise ValueError(f'#{n}: its tags and spots have to be lists')
        if not it['spots'] and not it.get('dyn'):
            raise ValueError(f'#{n}: it has no spot on a page')
        for spot in it['spots']:
            if spot.get('page') not in PAGES and spot.get('page') not in GROUPS:
                raise ValueError(f'#{n}: there is no page {spot.get("page")!r}')
            if spot.get('type') not in ('text', 'attr') or not spot.get('find') \
                    or (spot['type'] == 'attr' and not spot.get('attr')):
                raise ValueError(f'#{n}: one of its spots does not say what to find')
    return case


def entry(slug):
    """(stamp, case) for a case, read again whenever its file changes. A
    file that can't be used leaves the last good one in place, and a case
    that has never had a good one is None: not here yet."""
    path = data_path(slug)
    try:
        now = stamp(path)
    except OSError:
        return None
    kept = _files.get(path)
    if not kept or kept[0] != now:
        try:
            case = read_case(path)
        except (OSError, ValueError, TypeError, AttributeError) as e:
            print(f'{path} was not used: {e}', file=sys.stderr, flush=True)
            case = kept[1] if kept else None
        kept = _files[path] = (now, case)
    return kept if kept[1] else None


def load(slug):
    return entry(slug)[1]


def slugs():
    """The cases that have suggestions and a page to show them on."""
    try:
        names = sorted(f[:-5] for f in os.listdir(DATA) if f.endswith('.json'))
    except OSError:
        return []
    return [s for s in names if SLUG.match(s) and os.path.isfile(page_path(s, 'case')) and entry(s)]


def url(slug, key):
    return f'{PREFIX}/{slug}/{PAGES[key][0]}'


# ── A case against its live pages ─────────────────────────────────────────

_surveys = {}


def page_files(slug):
    paths = {key: page_path(slug, key) for key in PAGES}
    return {key: p for key, p in paths.items() if os.path.isfile(p)}


def survey(slug, wording):
    """Every suggestion as it stands against the pages right now, and where
    each is to be drawn: (rows, {page: wraps}, {page: its HTML}). Kept until
    a page, the suggestions or Key's wording changes. The pages read letter
    by letter are not kept: they are twenty times the size of the HTML, and
    quick to make again."""
    paths = page_files(slug)
    at, case = entry(slug)
    sign = (tuple(stamp(p) for p in paths.values()), at, tuple(sorted(wording.items())))
    kept = _surveys.get(slug)
    if kept and kept[0] == sign:
        return kept[1]
    pages = {}
    for key, p in paths.items():
        with open(p, encoding='utf-8') as f:
            pages[key] = marks.Page(f.read())
    wraps = {key: [] for key in pages}
    rows = [stand(slug, it, wording.get(it['n']), pages, wraps) for it in case['items']]
    out = rows, wraps, {key: pg.src for key, pg in pages.items()}
    _surveys[slug] = (sign, out)
    return out


def revision(slug):
    """Changes when what a page here is made from does: the case's own
    pages, its suggestions, or the review's script and stylesheet. A page
    left open asks for it to find out whether it has gone out of date."""
    parts = [stamp(p) for p in page_files(slug).values()] + [entry(slug)[0]]
    parts += [static_v('review.js'), static_v('review.css')]
    return hashlib.sha256(repr(parts).encode()).hexdigest()[:12]


def new_words(it, si, mine):
    """What spot `si` would say once the change is made, likeliest first:
    Key's wording, the wording noted when it was made, the suggestion."""
    out = []
    for t in (mine, it.get('done'), it['try'] if it['kind'] == 'text' else None):
        if not t:
            continue
        lines = t.split('\n')
        if len(it['spots']) == 1:
            out.append(t)
        elif len(lines) == len(it['spots']):
            out.append(lines[si])
    return out


def stand(slug, it, mine, pages, wraps):
    """One suggestion as it stands: found as it was (open), found as it
    would read (applied), or neither, because the page has moved on."""
    n, level = it['n'], it['level']
    on, shown, current, states, draw, place = [], [], [], [], [], None
    for si, spot in enumerate(it['spots']):
        keys = [k for k in GROUPS.get(spot['page'], [spot['page']]) if k in pages]
        was = re.sub(r'\s+', ' ', spot['find']).strip()
        words = new_words(it, si, mine)
        # A suggestion can name a line only to say it stays. That line can't
        # tell whether the change has been made; the others can.
        stays = any(marks.needle(t) == marks.needle(was) for t in words)
        words = [t for t in words if marks.needle(t) != marks.needle(was)]
        for key in keys:
            pg = pages[key]
            if key not in on:
                on.append(key)
            text, chain, state = was, None, 'gone'
            if spot['type'] == 'attr':
                hit = pg.find_attr(spot['attr'], spot['find'])
                new = next((h for t in words if (h := pg.find_attr(spot['attr'], t))), None)
                if hit:
                    el, state = hit[0], 'open'
                    draw.append((key, (el.os, max(el.oe, el.ce or 0), n, level, 'box')))
                    chain = el.chain()
                elif new:
                    state, chain = 'done', new[0].chain()
                    if key == keys[0]:
                        current.append(new[0].attrs[spot['attr']])
            else:
                old = pg.find(spot['find'], spot.get('inside'), spot.get('mark'))
                new = next((h for t in words if (h := pg.find(t))), [])
                # A change that only adds a sentence leaves the old words on
                # the page inside the new ones, and is made all the same.
                left = [o for o in old if not any(a <= o[0] and o[1] <= b for a, b in new)]
                if new and not left:
                    state, chain = 'done', pg.chars[new[0][0]][3].chain()
                    if key == keys[0]:
                        current.append(pg.text(*new[0]))
                elif left:
                    state, chain = 'open', pg.chars[left[0][0]][3].chain()
                    hits = left if spot.get('all') else left[:1]
                    draw += [(key, (*pg.span(i, j), n, level, 'mark')) for i, j in hits]
                    text = pg.text(*left[0]) + (f' ({len(hits)} places)' if len(hits) > 1 else '')
            if not stays:
                states.append(state)
            if place is None and chain:
                place = marks.place_of(chain)
            if key == keys[0]:
                shown.append(text)

    made = bool(it.get('done') or it.get('done_note'))
    if it.get('covered'):
        status = 'covered'
    elif it.get('dyn') and not states:
        on, status = [it['sec']], 'applied' if made else 'open'
        place = 'Made by the page’s script, so it appears when you use the plan'
    elif 'open' in states:
        status = 'passed' if it.get('passed') else 'partial' if 'done' in states else 'open'
    elif 'done' in states or made:      # made; any part not found has been rewritten since
        status = 'applied'
    else:
        status = 'passed' if it.get('passed') else 'moved'

    # What can still be decided is drawn; review.js mutes what was passed.
    if status in ('open', 'partial', 'passed'):
        for key, wrap in draw:
            wraps[key].append(wrap)

    now, try_ = it.get('now') or '\n'.join(shown), marks.smart(it['try'])
    if it['kind'] == 'idea':
        now_html, try_html = html.escape(now, quote=False), html.escape(try_, quote=False)
    else:
        now_html, try_html = marks.diff(now, try_)
    row = {'n': n, 'sec': it['sec'], 'where': it['where'], 'level': level, 'tags': it['tags'],
           'kind': it['kind'], 'place': place, 'now': now, 'try': try_, 'nowHtml': now_html,
           'tryHtml': try_html, 'why': marks.smart(it['why']), 'note': marks.smart(it.get('note')),
           'pages': on, 'dyn': it.get('dyn'), 'status': status}
    if status == 'passed':
        row['passed'] = it['passed']
    elif status in ('applied', 'covered'):
        row['doneNote'] = marks.smart(it.get('done_note'))
        if current:
            row['wasHtml'], row['curHtml'] = marks.diff(now, '\n'.join(current))
    return row


def listing(slug, wording):
    """What suggestions.js carries: the rows, and what they are read with."""
    rows, _, pages = survey(slug, wording)
    case = load(slug)
    meta = {'case': slug, 'title': case['title'], 'written': case.get('exported'),
            'base': PREFIX, 'room': ROOM, 'list': f'{PREFIX}/{slug}/list/',
            'pages': {k: {'label': PAGES[k][1], 'url': url(slug, k)} for k in pages},
            'sections': SECTIONS, 'levels': LEVELS, 'patterns': case.get('patterns', [])}
    return {'meta': meta, 'items': rows}


def standing(row, picks):
    """Where a suggestion has got to, all told. review.js has the same."""
    if row['status'] in ('applied', 'covered'):
        return 'applied'
    if row['status'] == 'moved':
        return 'moved'
    pick = picks.get(row['n'])
    return pick['state'] if pick else 'passed' if row['status'] == 'passed' else 'waiting'


# ── What Key has decided ──────────────────────────────────────────────────

STATES = ('approved', 'passed', 'waiting')
_db_lock = threading.Lock()


@contextmanager
def db(write=False):
    """One connection for one piece of work: committed if it ends well,
    rolled back if not, and closed either way. Reading never makes the file."""
    conn = sqlite3.connect(DB_PATH, timeout=10) if write \
        else sqlite3.connect(f'file:{DB_PATH}?mode=ro', uri=True, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def init_db():
    os.makedirs(os.path.dirname(os.path.abspath(DB_PATH)), exist_ok=True)
    with _db_lock, db(write=True) as conn:
        conn.executescript('''
            CREATE TABLE IF NOT EXISTS picks (
                slug    TEXT NOT NULL,
                n       INTEGER NOT NULL,
                state   TEXT NOT NULL,      -- approved, passed or waiting
                wording TEXT,               -- Key's own version, if there is one
                at      TEXT NOT NULL,
                PRIMARY KEY (slug, n)
            );
            CREATE TABLE IF NOT EXISTS log (    -- every change, so none is lost for good
                id      INTEGER PRIMARY KEY AUTOINCREMENT,
                slug    TEXT NOT NULL,
                n       INTEGER NOT NULL,
                state   TEXT NOT NULL,
                wording TEXT,
                at      TEXT NOT NULL
            );''')


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')


def picks_for(slug):
    with db() as conn:
        rows = conn.execute('SELECT n, state, wording FROM picks WHERE slug = ?', (slug,)).fetchall()
    return {r['n']: {'state': r['state'], 'wording': r['wording']} for r in rows}


def wording_in(picks):
    return {n: p['wording'] for n, p in picks.items() if p['wording']}


def clean_change(c, known):
    """One change as (n, what to set), or ValueError. It says only what was
    changed, a state or a wording, so a page left open since before the
    other one was changed can't undo it."""
    n = c.get('n') if isinstance(c, dict) else None
    if type(n) is not int or n not in known:
        raise ValueError('there is no such suggestion now')
    to = {}
    if 'state' in c:
        if c['state'] not in STATES:
            raise ValueError('there is no such state')
        to['state'] = c['state']
    if 'wording' in c:
        w = c['wording']
        if w is not None:
            if not isinstance(w, str):
                raise ValueError('that is not wording')
            if len(w) > MAX_WORDING:
                raise ValueError('that wording is too long')
            w = '\n'.join(l.rstrip() for l in re.split(r'\r\n|\r|\n', w)).strip() or None
        to['wording'] = w
    if not to:
        raise ValueError('nothing was changed')
    return n, to


def save_changes(slug, raw):
    """Write the changes down. Returns {n: how it stands now} for the ones
    kept and {n: why not} for the rest: one that can't be kept never holds
    up the others."""
    start = {it['n']: 'passed' if it.get('passed') else 'waiting' for it in load(slug)['items']}
    good, refused = [], {}
    for c in raw:
        try:
            good.append(clean_change(c, start))
        except ValueError as e:
            refused[str(c.get('n')) if isinstance(c, dict) else '?'] = str(e)
    now, at = {}, now_iso()
    with _db_lock, db(write=True) as conn:
        for n, to in good:
            row = conn.execute('SELECT state, wording FROM picks WHERE slug = ? AND n = ?', (slug, n)).fetchone()
            pick = {**(dict(row) if row else {'state': start[n], 'wording': None}), **to}
            if pick == {'state': start[n], 'wording': None}:        # back to how it started
                conn.execute('DELETE FROM picks WHERE slug = ? AND n = ?', (slug, n))
            else:
                conn.execute('INSERT OR REPLACE INTO picks (slug, n, state, wording, at) VALUES (?, ?, ?, ?, ?)',
                             (slug, n, pick['state'], pick['wording'], at))
            conn.execute('INSERT INTO log (slug, n, state, wording, at) VALUES (?, ?, ?, ?, ?)',
                         (slug, n, pick['state'], pick['wording'], at))
            now[n] = pick
    return now, refused


# ── The page, marked up ───────────────────────────────────────────────────

_static = {}


def static_v(name):
    """A stylesheet or script's version, from what is in it."""
    path = os.path.join(HERE, 'static', name)
    now = stamp(path)
    if _static.get(name, (None,))[0] != now:
        with open(path, 'rb') as f:
            _static[name] = (now, hashlib.sha256(f.read()).hexdigest()[:10])
    return _static[name][1]


def as_js(value):
    """JSON that is safe inside a <script>."""
    return json.dumps(value, ensure_ascii=False).replace('<', '\\u003c').replace('\u2028', '\\u2028').replace('\u2029', '\\u2029')


def scripts(slug, page, picks):
    mine = {'page': page, 'csrf': csrf_token(), 'rev': revision(slug), 'picks': picks}
    return (f'    <script>window.RV_MINE = {as_js(mine)};</script>\n'
            f'    <script src="{PREFIX}/{slug}/suggestions.js" defer></script>\n'
            f'    <script src="{PREFIX}/static/review.js?v={static_v("review.js")}" defer></script>\n')


def style():
    return f'    <link rel="stylesheet" href="{PREFIX}/static/review.css?v={static_v("review.css")}">\n'


ANALYTICS = re.compile(r'<script\b[^>]*googletagmanager\.com[^>]*>\s*</script>\s*'
                       r'<script>(?:(?!</script>).)*?\bgtag\((?:(?!</script>).)*</script>', re.S)


def marked_page(slug, key, picks):
    """A live page with the suggestions drawn on it. Links between this
    case's pages stay in the review; the visit is not counted."""
    rows, wraps, pages = survey(slug, wording_in(picks))
    decided = {r['n']: 'passed' for r in rows if r['status'] == 'passed'}
    decided |= {n: p['state'] for n, p in picks.items()}
    page = marks.draw(pages[key], sorted(wraps[key], key=lambda w: (decided.get(w[2]) == 'passed', w)), decided)
    page = ANALYTICS.sub('', page).replace('googletagmanager.com', 'invalid')
    folders = '|'.join(re.escape(f) for f, _ in PAGES.values() if f)
    page = re.sub(rf'\b(href|data-chronology)="/case-chronicle/{slug}/((?:{folders})?)(?=["#?])',
                  rf'\1="{PREFIX}/{slug}/\2', page)
    page = page.replace('<title>', '<title>Review · ', 1)
    page = page.replace('</head>', style() + '</head>', 1)
    page = page.replace(f'<body data-case="{slug}"', f'<body data-case="{slug}" data-rv-page="{key}"', 1)
    end = page.rfind('</body>')
    return page[:end] + scripts(slug, key, picks) + page[end:]


def framed(src, title, crumbs, heading, lede, body, after=''):
    """A page of the review's own in the site's frame: its nav, stylesheet
    and light are lifted from a case's page, so they never fall behind it."""
    def lift(pattern):
        m = re.search(pattern, src, re.S)
        return m.group(0) if m else ''

    return f'''<!DOCTYPE html>
<html lang="en-US">

<head>
    <meta charset="UTF-8">
    <meta name="color-scheme" content="only light">
    <meta name="darkreader-lock">
    {lift(r"<script>[(]function[(][)][{]var r=document[.]documentElement;.*?</script>")}
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="robots" content="noindex, nofollow">
    {lift(r'<link rel="stylesheet" href="/case-chronicle/chronicle[.]css[^>]*>')}
    {lift(r'<link[^>]*fonts[.]googleapis[.]com/css2[^>]*>')}
{style()}    <link rel="icon" type="image/x-icon" href="/favicon.ico">
    <title>Review · {html.escape(title)}</title>
</head>

<body class="rv-index" data-rv-page="list">
    <a href="#main-content" class="skip-link">Skip to content</a>
    {lift(r'<nav class="site-nav">.*?</nav>')}
    <main id="main-content">
        <header class="masthead rvx-head">
            <div class="wrap">
                {crumbs}
                <h1 class="masthead-title">{html.escape(heading)}</h1>
                <p class="rvx-lede" data-rvx="lede">{html.escape(lede)}</p>
            </div>
        </header>
        <div class="wrap" data-rvx="body">{body}</div>
    </main>
{after}</body>

</html>
'''


def list_page(slug, picks):
    """One case's suggestions. review.js fills it in."""
    _, _, pages = survey(slug, wording_in(picks))
    title = load(slug)['title']
    ways = [(f'{PREFIX}/', 'All cases')] if len(slugs()) > 1 else []
    ways.append((f'/case-chronicle/{slug}/', 'The case page as readers see it'))
    crumbs = ' '.join(f'<a href="{href}">&larr;&nbsp; {words}</a>' for href, words in ways)
    return framed(pages['case'], title, f'<p class="crumb rvx-ways">{crumbs}</p>', title, '',
                  '<noscript>This page needs JavaScript.</noscript>', scripts(slug, 'list', picks))


def cases_page(found):
    """Every case with suggestions, and how many are waiting in each."""
    doors, total, src = [], 0, ''
    for slug in found:
        picks = picks_for(slug)
        rows, _, pages = survey(slug, wording_in(picks))
        src = src or pages['case']
        n = Counter(standing(r, picks) for r in rows)
        total += n['waiting']
        said = [f'{n["waiting"]} waiting'] + [f'{n[k]} {words}' for k, words in
                (('approved', 'approved'), ('applied', 'on the pages'), ('moved', 'to look at again')) if n[k]]
        doors.append(f'<li><a href="{PREFIX}/{slug}/list/"><b>{html.escape(load(slug)["title"])}</b> '
                     f'<span>{" · ".join(said)}</span></a></li>')
    lede = f'{total} waiting for you across {len(found)} cases.' if total else 'Nothing is waiting for you.'
    return framed(src, 'every case', '', 'Suggestions', lede,
                  f'<ul class="rvx-all">{"".join(doors)}</ul>')


# ── Who is asking ─────────────────────────────────────────────────────────

if Flask:
    app = Flask(__name__, static_folder=None)
    app.url_map.strict_slashes = False      # a redirect from here would lose the prefix
    app.config.update(
        MAX_CONTENT_LENGTH=2 * 1024 * 1024,
        SESSION_COOKIE_NAME='cc_review',
        SESSION_COOKIE_PATH=PREFIX,                     # sent to these addresses and nowhere else
        SESSION_COOKIE_HTTPONLY=True,                   # no script on any page can read it
        SESSION_COOKIE_SECURE=COOKIE_SECURE,            # HTTPS only (off for the local dev server)
        SESSION_COOKIE_SAMESITE='Strict',               # never sent on a request another site starts
        PERMANENT_SESSION_LIFETIME=datetime.timedelta(hours=SESSION_HOURS),
    )


def configure(secret_key, owner_hash):
    if not secret_key or len(secret_key) < 32:
        sys.exit('REVIEW_SECRET_KEY is required: at least 32 characters (python3 -c "import secrets; print(secrets.token_urlsafe(48))")')
    if not owner_hash:
        sys.exit('REVIEW_OWNER_HASH is required (python3 review.py write-config)')
    app.secret_key = secret_key
    app.config['OWNER_HASH'] = owner_hash


def client_ip():
    # Apache appends the real peer as the LAST X-Forwarded-For entry; anything
    # before it is whatever the client chose to send.
    fwd = request.headers.get('X-Forwarded-For', '')
    return fwd.split(',')[-1].strip() if fwd else (request.remote_addr or '')


def same_origin():
    return request.headers.get('Origin', '').rstrip('/') in ALLOWED_ORIGINS


def csrf_token():
    """What a save has to carry: something only a page served to the owner
    knows. The same for every sign-in, so signing in again in one tab
    doesn't turn away what another tab has to save."""
    return hmac.new(app.secret_key.encode(), b'review save', hashlib.sha256).hexdigest()


def csrf_ok():
    return hmac.compare_digest(request.headers.get('X-Review-CSRF', '').encode(), csrf_token().encode())


def password_mark():
    """Goes in the cookie in place of a plain yes, and is different for a
    different password, so a new one signs out every browser that used the
    old one."""
    return hmac.new(app.secret_key.encode(), app.config['OWNER_HASH'].encode(), hashlib.sha256).hexdigest()[:24]


def signed_in():
    """Signed in, and heard from lately. The time last heard from is
    written back every few minutes, which is what keeps a sitting going."""
    if not hmac.compare_digest(str(session.get('owner', '')).encode(), password_mark().encode()):
        return False
    now, seen = int(time.time()), session.get('seen', 0)
    if now - seen > SESSION_HOURS * 3600:
        session.clear()
        return False
    if now - seen > 300:
        session['seen'] = now
    return True


_fails_lock = threading.Lock()
_fails_by_ip = {}
_fails_all = deque()


def _prune(q, now):
    while q and q[0] < now - LOGIN_WINDOW_SEC:
        q.popleft()


def locked_out(ip):
    now = time.time()
    with _fails_lock:
        _prune(_fails_all, now)
        for other in list(_fails_by_ip):        # so an address that gave up is forgotten
            _prune(_fails_by_ip[other], now)
            if not _fails_by_ip[other]:
                del _fails_by_ip[other]
        return len(_fails_all) >= LOGIN_FAILS_GLOBAL or len(_fails_by_ip.get(ip, ())) >= LOGIN_FAILS_PER_IP


def note_fail(ip):
    now = time.time()
    with _fails_lock:
        _fails_all.append(now)
        _fails_by_ip.setdefault(ip, deque()).append(now)


def body_json():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        abort(400)
    return data


# ── Routes ────────────────────────────────────────────────────────────────

def routes():
    @app.before_request
    def guard():
        """Everything but signing in and out is the owner's. A page sends
        anyone else to the room; what a page asks for itself is told no."""
        if request.endpoint in ('login', 'logout') or signed_in():
            return None
        if request.endpoint in ('suggestions', 'get_picks', 'put_picks', 'static_file') \
                or request.method not in ('GET', 'HEAD'):
            return jsonify(error='signed out'), 401
        return redirect(ROOM)

    @app.after_request
    def headers(response):
        response.headers.setdefault('Cache-Control', 'no-store')
        response.headers.setdefault('X-Robots-Tag', 'noindex, nofollow')
        response.headers.setdefault('X-Content-Type-Options', 'nosniff')
        response.headers.setdefault('X-Frame-Options', 'DENY')
        response.headers.setdefault('Content-Security-Policy',
                                    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'")
        response.headers.setdefault('Referrer-Policy', 'same-origin')
        return response

    @app.errorhandler(400)
    def bad(_e):
        return jsonify(error='bad request'), 400

    @app.errorhandler(404)
    def missing(_e):
        return ('<!DOCTYPE html><meta charset="utf-8"><title>Review</title>'
                f'<p>There is no page here. <a href="{PREFIX}/">Back to the suggestions</a></p>'), 404

    @app.errorhandler(413)
    def big(_e):
        return jsonify(error='too large'), 413

    @app.post('/login')
    def login():
        if not same_origin():
            return jsonify(error='bad origin'), 403
        ip = client_ip()
        if locked_out(ip):
            return jsonify(error='too many tries; wait a while'), 429
        password = body_json().get('password')
        if not isinstance(password, str) or len(password) > 1024 \
                or not check_password_hash(app.config['OWNER_HASH'], password):
            note_fail(ip)
            time.sleep(0.5)     # one wrong guess costs time too
            return jsonify(error='wrong password'), 401
        session.clear()
        session['owner'] = password_mark()
        session['seen'] = int(time.time())
        app.logger.info('owner signed in from %s', ip)
        return jsonify(owner=True, next=f'{PREFIX}/')

    @app.post('/logout')
    def logout():
        if not same_origin():
            return jsonify(error='bad origin'), 403
        session.clear()
        return jsonify(owner=False)

    @app.get('/')
    def home():
        found = slugs()
        if not found:
            return ('<!DOCTYPE html><meta charset="utf-8"><title>Review</title>'
                    '<p>You’re in, but no suggestions have been sent over from the Mac yet.</p>')
        return cases_page(found) if len(found) > 1 else redirect(f'{PREFIX}/{found[0]}/list/')

    @app.get('/static/<name>')
    def static_file(name):
        response = send_from_directory(os.path.join(HERE, 'static'), name)
        response.headers['Cache-Control'] = 'private, no-cache'     # kept, and asked about each time
        return response

    @app.get('/<slug>/list/')
    def the_list(slug):
        known(slug)
        return list_page(slug, picks_for(slug))

    @app.get('/<slug>/')
    @app.get('/<slug>/<view>/')
    def a_page(slug, view=''):
        known(slug)
        key = next((k for k, (folder, _) in PAGES.items() if folder.rstrip('/') == view), None)
        if key is None or not os.path.isfile(page_path(slug, key)):
            abort(404)
        return marked_page(slug, key, picks_for(slug))

    @app.get('/<slug>/suggestions.js')
    def suggestions(slug):
        known(slug)
        body = 'window.RV = ' + as_js(listing(slug, wording_in(picks_for(slug)))) + ';\n'
        response = app.response_class(body, mimetype='text/javascript')
        response.headers['Cache-Control'] = 'private, no-cache'
        response.add_etag()
        return response.make_conditional(request)

    @app.get('/<slug>/picks')
    def get_picks(slug):
        """For a page that has been away: anything decided meanwhile, and
        whether the page itself is out of date."""
        known(slug)
        return jsonify(picks=picks_for(slug), rev=revision(slug))

    @app.put('/<slug>/picks')
    def put_picks(slug):
        if not same_origin() or not csrf_ok():
            return jsonify(error='not from a page of the review'), 403
        known(slug)
        changes = body_json().get('changes')
        if not isinstance(changes, list) or not 0 < len(changes) <= MAX_CHANGES:
            abort(400)
        picks, refused = save_changes(slug, changes)
        return jsonify(picks=picks, refused=refused)


def known(slug):
    if not SLUG.match(slug) or slug not in slugs():
        abort(404)


if Flask:
    routes()


# ── Command line ──────────────────────────────────────────────────────────

def check(slug):
    """Say what is wrong with a case's file, and which suggestions the pages
    no longer have. 1 if anything."""
    try:
        read_case(data_path(slug))
    except (OSError, ValueError, TypeError, AttributeError) as e:
        print(f'{slug}: this file can\'t be used, and won\'t be: {e}')
        return 1
    if not os.path.isfile(page_path(slug, 'case')):
        print(f'{slug}: there is no such case on the site')
        return 1
    rows, wraps, _ = survey(slug, {})
    gone_by = {r['n'] for r in rows if r['status'] == 'passed'}
    count = {}
    for r in rows:
        count[r['status']] = count.get(r['status'], 0) + 1
    print(f'{slug}: ' + ', '.join(f'{v} {k}' for k, v in sorted(count.items(), key=lambda x: -x[1])))
    bad = 0
    for r in rows:
        if r['status'] == 'moved':
            bad += 1
            print(f'  #{r["n"]} {r["where"]}: the page no longer says {r["now"][:90]!r}')
    for key, ws in wraps.items():
        ws = sorted(w for w in ws if w[2] not in gone_by)
        for a, b in zip(ws, ws[1:]):
            if b[0] < a[1]:
                bad += 1
                print(f'  #{a[2]} and #{b[2]} overlap on the {PAGES[key][1]}; only the first is highlighted')
    return 1 if bad else 0


def show_picks(slug, as_json):
    """The approvals still to be made on the pages, for whoever makes them."""
    if not entry(slug):
        sys.exit(f'There are no suggestions for {slug} here.')
    picks = picks_for(slug)
    rows, _, _ = survey(slug, wording_in(picks))
    out = [{'n': r['n'], 'where': r['where'], 'pages': [PAGES[p][1] for p in r['pages']], 'kind': r['kind'],
            'status': r['status'], 'now': r['now'], 'approved': picks[r['n']]['wording'] or r['try'],
            'whose': 'Key' if picks[r['n']]['wording'] else 'as suggested', 'why': r['why'], 'note': r['note']}
           for r in rows if picks.get(r['n'], {}).get('state') == 'approved' and standing(r, picks) != 'applied']
    if as_json:
        print(json.dumps(out, ensure_ascii=False, indent=1))
        return
    print(f'{len(out)} approved for {slug} and not on the pages yet')
    for p in out:
        print(f'\n#{p["n"]} · {p["where"]} · {", ".join(p["pages"])} · {p["whose"]}'
              + (' · THE PAGE HAS CHANGED HERE' if p['status'] == 'moved' else ''))
        print('  now:      ' + p['now'].replace('\n', '\n            '))
        print('  approved: ' + p['approved'].replace('\n', '\n            '))
        if p['note']:
            print('  note:     ' + p['note'])


def write_config(path):
    """Ask for a password and write config.env.example out to `path` with
    its hash and a new cookie key filled in. The password is never kept. A
    file already there keeps its other lines and gets the new password."""
    from_ = path if os.path.exists(path) else os.path.join(HERE, 'config.env.example')
    with open(from_) as f:
        text = f.read()
    while True:
        pw = getpass.getpass('   Password (12 characters or more; nothing shows as you type): ')
        if len(pw) < 12:
            print('   That is too short.')
        elif getpass.getpass('   The same again: ') != pw:
            print('   The two did not match.')
        else:
            break
    text = re.sub(r"(?m)^REVIEW_OWNER_HASH=.*$", lambda _: f"REVIEW_OWNER_HASH='{generate_password_hash(pw)}'", text)
    text = re.sub(r'(?m)^REVIEW_SECRET_KEY=$', lambda _: f'REVIEW_SECRET_KEY={secrets.token_urlsafe(48)}', text)
    with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640), 'w') as f:
        f.write(text)


def _serve_dev(port):
    """The site and this service on one origin, for trying it here."""
    from werkzeug.middleware.dispatcher import DispatcherMiddleware

    site = Flask('site', static_folder=None)

    @site.route('/', defaults={'path': ''})
    @site.route('/<path:path>')
    def static_site(path):
        full = os.path.join(SITE, path)
        if os.path.isdir(full):
            if path and not path.endswith('/'):
                return redirect(f'/{path}/')
            path = os.path.join(path, 'index.html')
        response = send_from_directory(SITE, path)
        response.headers['Cache-Control'] = 'no-store'
        return response

    site.wsgi_app = DispatcherMiddleware(site.wsgi_app, {PREFIX: app})
    print(f'Review dev: http://localhost:{port}{ROOM}  (suggestions {DATA}, approvals {DB_PATH})', flush=True)
    site.run(host='127.0.0.1', port=port, debug=False, threaded=True)


def main(argv):
    global DATA, DB_PATH, ALLOWED_ORIGINS
    cmd = argv[1] if len(argv) > 1 else ''
    names = [a for a in argv[2:] if not a.startswith('-')]
    if cmd in ('write-config', 'dev') and not Flask:
        sys.exit('This needs Flask.')
    if cmd == 'write-config' and len(names) == 1:
        write_config(names[0])
        return
    if cmd == 'picks' and len(names) == 1:
        show_picks(names[0], '--json' in argv)
        return
    if cmd == 'check':
        every = sorted(f[:-5] for f in os.listdir(DATA) if f.endswith('.json') and not f.startswith('.'))
        sys.exit(max([check(s) for s in (names or every)], default=0))
    if cmd == 'dev':
        port = int(os.environ.get('PORT', '8793'))
        home = os.path.expanduser('~/fen-review')
        DATA = os.environ.get('REVIEW_DATA', os.path.join(home, 'data'))
        DB_PATH = os.environ.get('REVIEW_DB', os.path.join(home, 'dev.db'))
        ALLOWED_ORIGINS = {f'http://localhost:{port}', f'http://127.0.0.1:{port}'}
        app.config['SESSION_COOKIE_SECURE'] = False
        configure(os.environ.get('REVIEW_SECRET_KEY') or secrets.token_urlsafe(48),
                  os.environ.get('REVIEW_OWNER_HASH') or generate_password_hash('dev'))
        init_db()
        _serve_dev(port)
        return
    sys.exit('usage: review.py write-config <file> | picks <case> [--json] | check [<case>] | dev')


if __name__ == '__main__':
    main(sys.argv)
elif Flask and os.environ.get('CONFIG_FILE'):
    # under gunicorn: the service proper
    configure(os.environ.get('REVIEW_SECRET_KEY'), os.environ.get('REVIEW_OWNER_HASH'))
    init_db()
