#!/usr/bin/env python3
"""
A side-by-side report of how a Case Chronicle quiz has been taken, set-aside
runs included: reader types, every question's Yes/Unsure/No, the exit poll, where
readers came from, and their devices and browsers. Read-only: it changes
nothing.

On the server:

    sudo python3 /var/www/frontendneeded.com/preside-by-side/server/quiz_report.py \\
        --split 2026-12-11T22:00

Run as root, it reads Apache's access logs (root-only) to work out where
each reader came from, then switches to the database's own user before it
opens the database, so it can never leave root-owned files beside it.
Run as the service user instead (sudo -u preside ...) and everything but
the sources still works.

Columns:
    Before   runs that started before --split (UTC)
    Since    runs that started at or after it, counted or set aside
    All      both, plus any runs --add-from finds only in a backup
    Today    runs that started today, in --tz
Without --split there is one column for everything, plus Today.

With --by, the columns are the answers to one exit poll question instead,
so the whole report compares the readers who gave each:

    sudo python3 .../quiz_report.py --quiz doe-v-bonnell --by community

The exit poll, and every figure under --by, counts only runs that are not
set aside. Everyone who answers it chose to, after finishing, so it speaks
for those readers and not for every reader.

Options:
    --by community             columns by a poll question: community, found,
                               age, gender or education (not with --split)
    --split 2026-12-11T22:00   where Before ends and Since begins (UTC)
    --add-from PATH            also read quiz rows from another database (a
                               backup); rows found only there are added to
                               Since and All as "deleted, in backup"
    --quiz doe-v-bonnell       one quiz (default: every quiz in quizzes.py)
    --tz America/Chicago       time zone for "Today" and the header
    --day 2026-12-12           show that day in the Today column instead
    --logs GLOB                Apache logs (default /var/log/httpd/access_log*;
                               .gz is read too); "-" reads them from stdin
    --window-hours 6           how far before a run's first answer to look
                               for the visit that brought it
    --no-color                 plain text, for saving to a file
    --color                    colors even when piped: ... | less -R
    --db PATH                  default $DB_PATH, else the service's database

How a run's source is found: the reader's address is hashed the way the
service hashes it (RATING_IP_HASH_SECRET, read from the config file), so
each run can be matched to its address in Apache's log. Its source is the
referrer of the last page load from outside the site, by that address, in
the hours before the run's first answer. "No referrer" is what a click
from a chat app, a phone app or a typed address looks like. Apache keeps
about four weeks of logs, so older runs show as "not in the log".

Figures are real readers only. The page itself adds a made-up result per
reader type (result_seed in quizzes.py); this report never does.
"""

import argparse
import datetime
import glob
import gzip
import hashlib
import hmac
import html
import ipaddress
import os
import re
import sqlite3
import statistics
import sys
import textwrap
from collections import Counter, defaultdict
from pathlib import Path
from zoneinfo import ZoneInfo

from quizzes import QUIZ_CHOICES, QUIZZES

DEFAULT_DB = '/var/lib/preside-by-side/suggestions.db'
DEFAULT_CONFIG = '/etc/preside-by-side/config.env'
DEFAULT_LOGS = '/var/log/httpd/access_log*'
SITE_ROOT = Path(__file__).resolve().parents[2]
CHOICE_WORDS = {'yes': 'Yes', 'unsure': 'Unsure', 'no': 'No'}

# ── terminal ───────────────────────────────────────────────────────────────

COLOR = True


def _sgr(code, s):
    return f'\033[{code}m{s}\033[0m' if COLOR else s


def bold(s):
    return _sgr('1', s)


def dim(s):
    return _sgr('2', s)


def title(s, width):
    line = f'── {s} '
    return bold(line + '─' * max(0, width - len(line)))


BLOCKS = ' ▏▎▍▌▋▊▉█'


def bar(frac, width=5):
    eighths = round(max(0.0, min(1.0, frac)) * width * 8)
    full, part = divmod(eighths, 8)
    s = '█' * full + (BLOCKS[part] if part else '')
    return s.ljust(width)


LABEL_W = 24
CELL_W = 20


def cell(n, total):
    """'  123  45.6% ███▌ ' for a count out of a total; dim when zero."""
    if not total:
        return dim(f'{"-":>5}'.ljust(CELL_W))
    s = f'{n:>5,} {n * 100 / total:5.1f}% {bar(n / total)}'.ljust(CELL_W)
    return dim(s) if n == 0 else s


def num_cell(v):
    return f'{v:>12}'.ljust(CELL_W) if v != '' else ' ' * CELL_W


def row(label, cells, faint=False):
    lab = label if len(label) <= LABEL_W - 1 else label[:LABEL_W - 2] + '…'
    lab = lab.ljust(LABEL_W)
    return '  ' + (dim(lab) if faint else lab) + ''.join(cells)


# ── config, logs, privileges ───────────────────────────────────────────────

def read_config(path):
    vals = {}
    try:
        with open(path) as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                k, v = line.split('=', 1)
                vals.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    except OSError:
        pass
    return vals


LOG_RE = re.compile(
    r'^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) \S+ "([^"]*)" "([^"]*)"'
)
ASSET_RE = re.compile(r'\.[a-z0-9]{2,5}$', re.I)


def read_logs(spec):
    """Page loads from Apache's combined log: {ip: [(time, referrer, ua), ...]}.
    Only GETs of pages (no assets, no API) that didn't fail."""
    visits = defaultdict(list)
    if spec == '-':
        sources = [sys.stdin]
    else:
        paths = sorted(glob.glob(spec))
        if not paths:
            return None, 'no log files match ' + spec
        sources = paths
    for src in sources:
        if isinstance(src, str):
            opener = gzip.open if src.endswith('.gz') else open
            try:
                f = opener(src, 'rt', errors='replace')
            except OSError as exc:
                return None, f'cannot read {src}: {exc.strerror}'
        else:
            f = src
        with f:
            for line in f:
                m = LOG_RE.match(line)
                if not m:
                    continue
                ip, when, method, path, status, ref, ua = m.groups()
                if method != 'GET' or int(status) >= 400:
                    continue
                path = path.split('?', 1)[0]
                if path.startswith('/api/') or ASSET_RE.search(path):
                    continue
                try:
                    t = datetime.datetime.strptime(when, '%d/%b/%Y:%H:%M:%S %z')
                except ValueError:
                    continue
                visits[ip].append((t, ref, ua))
    for v in visits.values():
        v.sort()
    return visits, None


def drop_to_owner(path):
    """Running as root: become the database file's owner before opening it,
    so SQLite's side files are created as that user, never as root."""
    if os.geteuid() != 0:
        return
    st = os.stat(path)
    os.setgroups([])
    os.setgid(st.st_gid)
    os.setuid(st.st_uid)


# ── classification ─────────────────────────────────────────────────────────

SITE_HOSTS = {'frontendneeded.com', 'www.frontendneeded.com'}
TAILNET = ipaddress.ip_network('100.64.0.0/10')


def host_of(ref):
    if not ref or ref == '-':
        return ''
    h = re.sub(r'^[a-z]+://', '', ref.lower()).split('/', 1)[0].split(':', 1)[0]
    return h


def source_name(ip, ref):
    try:
        addr = ipaddress.ip_address(ip)
        if addr in TAILNET:
            return 'Tailscale (Key)'
        if addr.is_private or addr.is_loopback:
            return 'Home network'
    except ValueError:
        pass
    h = host_of(ref)
    if not h:
        return 'No referrer'
    h = h[4:] if h.startswith('www.') else h
    if 'rustlesearch' in h:
        return 'rustlesearch.dev'
    if h in ('t.co', 'x.com', 'twitter.com') or h.endswith('.x.com'):
        return 'X / Twitter'
    if 'discord' in h:
        return 'Discord'
    if 'reddit' in h:
        return 'Reddit'
    if h.startswith('google.') or '.google.' in h:
        return 'Google'
    if 'bing.' in h or 'duckduckgo' in h or 'search.brave' in h:
        return 'Other search'
    if 'youtube' in h or h == 'youtu.be':
        return 'YouTube'
    if 'twitch' in h:
        return 'Twitch'
    if 'kick.com' in h:
        return 'Kick'
    if 'destiny.gg' in h:
        return 'destiny.gg'
    return h


def device_name(ua):
    u = ua.lower()
    if not ua or ua == '-':
        return 'Unknown'
    if any(k in u for k in ('headless', 'python', 'curl', 'wget', 'go-http', 'bot', 'spider')):
        return 'Script / bot'
    if 'iphone' in u:
        return 'iPhone'
    if 'ipad' in u:
        return 'iPad'
    if 'android' in u:
        return 'Android'
    if 'windows' in u:
        return 'Windows'
    if 'cros' in u:
        return 'ChromeOS'
    if 'macintosh' in u or 'mac os x' in u:
        return 'Mac'
    if 'linux' in u:
        return 'Linux'
    return 'Other'


def browser_name(ua):
    u = ua.lower()
    if not ua or ua == '-':
        return 'Unknown'
    if 'headless' in u:
        return 'Headless Chrome'
    if 'edg/' in u:
        return 'Edge'
    if 'opr/' in u or 'opera' in u:
        return 'Opera'
    if 'firefox/' in u or 'fxios' in u:
        return 'Firefox'
    if 'arcmobile' in u or ' arc/' in u:
        return 'Arc'
    if 'crios' in u or 'chrome/' in u:
        return 'Chrome'
    if 'safari/' in u:
        return 'Safari'
    return 'Other'


# ── data ───────────────────────────────────────────────────────────────────

def columns_of(conn, table):
    return {r[1] for r in conn.execute(f'PRAGMA table_info({table})')}


def load(path, slug, aside_default=None):
    """Rows of one quiz from one database file: answers and results, each a
    dict with run, received_at, ip_hash, status (None = counted, or the
    set-aside reason) and choice/question or label."""
    conn = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    conn.row_factory = sqlite3.Row
    out = {}
    for table, extra in (('quiz_answers', 'question, choice'), ('quiz_results', 'label')):
        cols = columns_of(conn, table)
        if not cols:
            out[table] = []
            continue
        q = 'quarantined, quarantine_reason' if 'quarantined' in cols else '0 AS quarantined, NULL AS quarantine_reason'
        rows = conn.execute(
            f'SELECT run, received_at, ip_hash, {extra}, {q} FROM {table} WHERE quiz=? ORDER BY received_at',
            (slug,),
        ).fetchall()
        out[table] = [
            dict(r, status=aside_default or ((r['quarantine_reason'] or 'set aside') if r['quarantined'] else None))
            for r in rows
        ]
    # The exit poll has no status of its own: its run's result has it.
    out['quiz_polls'] = [dict(r) for r in conn.execute(
        'SELECT run, question, choice, other_text FROM quiz_polls WHERE quiz=? ORDER BY id', (slug,),
    )] if columns_of(conn, 'quiz_polls') else []
    conn.close()
    return out


def page_names(slug):
    """Display names for reader types and questions, from the quiz page."""
    types, questions = {}, {}
    page = SITE_ROOT / 'case-chronicle' / slug / 'quiz' / 'index.html'
    try:
        text = page.read_text()
    except OSError:
        return types, questions
    clean = lambda s: re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', s))).strip()
    for k, name in re.findall(r'<li data-type="([a-z0-9-]+)"[^>]*><b>(.*?)</b>', text, re.S):
        name = clean(name)
        # A long name would be cut off in the table: use its id instead.
        types.setdefault(k, name if len(name) <= LABEL_W - 1 else k.replace('-', ' ').capitalize())
    for k, h in re.findall(r'data-q="([a-z0-9-]+)"[^>]*>.*?<h2[^>]*>(.*?)</h2>', text, re.S):
        questions.setdefault(k, clean(h))
    return types, questions


def poll_names(slug):
    """The exit poll's words, from the quiz page: {question: its legend} and
    {(question, answer): its label}. Empty where the page can't be read, and
    then the ids stand in for them."""
    questions, answers = {}, {}
    page = SITE_ROOT / 'case-chronicle' / slug / 'quiz' / 'index.html'
    try:
        text = page.read_text(encoding='utf-8')
    except OSError:
        return questions, answers
    clean = lambda s: re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', s))).strip()
    for q, body in re.findall(r'<fieldset class="qz-poll-q" data-p="([a-z0-9-]+)"[^>]*>(.*?)</fieldset>', text, re.S):
        legend = re.search(r'<legend>(?:<span[^>]*>.*?</span>)?(.*?)</legend>', body, re.S)
        if legend:
            questions[q] = clean(legend.group(1))
        ids = dict(re.findall(r'<input class="qz-poll-r"[^>]* id="([^"]+)" value="([^"]+)"', body))
        for i, label in re.findall(r'<label class="qz-poll-o" for="([^"]+)">(.*?)</label>', body, re.S):
            if i in ids:
                answers[q, ids[i]] = clean(label)
    return questions, answers


def counted_runs(rows):
    """Finished runs that no row of theirs sets aside."""
    aside = {r['run'] for r in rows['quiz_answers'] + rows['quiz_results'] if r['status']}
    return {r['run'] for r in rows['quiz_results']} - aside


# ── report ─────────────────────────────────────────────────────────────────

def report(slug, quiz, rows, groups, group_names, visits, hash_key, tz, width, notes):
    answers = rows['quiz_answers']
    results = rows['quiz_results']
    type_names, q_names = page_names(slug)

    run_rows = defaultdict(list)
    for r in answers + results:
        run_rows[r['run']].append(r)
    first = {run: min(x['received_at'] for x in rs) for run, rs in run_rows.items()}
    run_groups = {run: [g for g in group_names if groups[g](run, t)] for run, t in first.items()}

    def in_group(g):
        return {run for run, gs in run_groups.items() if g in gs}

    G = {g: in_group(g) for g in group_names}

    def header():
        return '  ' + ' ' * LABEL_W + ''.join(bold(g.ljust(CELL_W)) for g in group_names)

    out = []
    w = out.append
    w('')
    w(bold(f'══ {slug} ' + '═' * max(0, width - len(slug) - 4)))
    for n in notes:
        w(dim('  ' + n))

    # Overview
    w('')
    w(title('Overview', width))
    w(header())
    finished = {run for run in run_rows if any('label' in x for x in run_rows[run])}
    started = {run for run in run_rows if any('choice' in x for x in run_rows[run])}

    def stat_row(label, fn):
        w(row(label, [num_cell(fn(G[g])) for g in group_names]))

    stat_row('Runs (started)', lambda s: f'{len(s & started):,}')
    stat_row('Finished', lambda s: f'{len(s & finished):,}')
    stat_row('Finish rate', lambda s: f'{len(s & finished) * 100 / len(s & started):.1f}%' if s & started else '-')
    stat_row('Readers (addresses)', lambda s: f'{len({x["ip_hash"] for run in s for x in run_rows[run]}):,}')
    stat_row('Answers', lambda s: f'{sum(1 for run in s for x in run_rows[run] if "choice" in x):,}')

    def median_gap(s):
        gaps = []
        for run in s:
            ts = sorted(datetime.datetime.fromisoformat(x['received_at']) for x in run_rows[run] if 'choice' in x)
            if len(ts) >= 3:
                gaps.append((ts[-1] - ts[0]).total_seconds() / (len(ts) - 1))
        return f'{statistics.median(gaps):.1f}s' if gaps else '-'

    stat_row('Median time/answer', median_gap)
    stat_row('Counted on the page', lambda s: f'{sum(1 for run in s if all(x["status"] is None for x in run_rows[run])):,}')
    reasons = Counter()
    run_reason = {}
    for run, rs in run_rows.items():
        st = next((x['status'] for x in rs if x['status']), None)
        run_reason[run] = st
        if st:
            reasons[st] += 1
    if reasons:
        stat_row('Set aside', lambda s: f'{sum(1 for run in s if run_reason[run]):,}')
        for reason, _ in reasons.most_common():
            stat_row('  ' + reason, lambda s, reason=reason: f'{sum(1 for run in s if run_reason[run] == reason):,}')

    # Reader types
    w('')
    w(title('Reader types (finished quizzes)', width))
    w(header())
    by_type = {g: Counter(x['label'] for run in G[g] for x in run_rows[run] if 'label' in x) for g in group_names}
    tot = {g: sum(by_type[g].values()) for g in group_names}
    for k in quiz['types']:
        w(row(type_names.get(k, k), [cell(by_type[g][k], tot[g]) for g in group_names]))
    w(row('total', [num_cell(f'{tot[g]:,}') for g in group_names], faint=True))

    # Questions
    w('')
    w(title('Questions', width))
    for i, qk in enumerate(quiz['questions'], 1):
        w('')
        name = q_names.get(qk, qk)
        w('  ' + bold(f'{i:>2}  {name}') + dim(f'  ({qk})'))
        w(header())
        by = {g: Counter(x['choice'] for run in G[g] for x in run_rows[run]
                         if x.get('question') == qk) for g in group_names}
        qt = {g: sum(by[g].values()) for g in group_names}
        for c in QUIZ_CHOICES:
            w(row('    ' + CHOICE_WORDS.get(c, c), [cell(by[g][c], qt[g]) for g in group_names]))
        w(row('    answered', [num_cell(f'{qt[g]:,}') for g in group_names], faint=True))

    # Exit poll
    if quiz.get('poll'):
        counted = counted_runs(rows)
        polls = [p for p in rows['quiz_polls'] if p['run'] in counted]
        p_names, a_names = poll_names(slug)
        w('')
        w(title('Exit poll (runs set aside left out)', width))
        w(header())
        took = {p['run'] for p in polls}
        w(row('Took the poll', [cell(len(G[g] & took), len(G[g] & counted)) for g in group_names]))
        for qk, spec in quiz['poll'].items():
            mine = [p for p in polls if p['question'] == qk]
            by = {g: Counter(p['choice'] for p in mine if p['run'] in G[g]) for g in group_names}
            pt = {g: sum(by[g].values()) for g in group_names}
            w('')
            w('  ' + bold(p_names.get(qk, qk)) + dim(f'  ({qk})'))
            for c in spec['choices']:
                w(row('    ' + a_names.get((qk, c), c), [cell(by[g][c], pt[g]) for g in group_names]))
            w(row('    answered', [num_cell(f'{pt[g]:,}') for g in group_names], faint=True))
            # What was typed, however it was capitalized, as first typed.
            seen, count = {}, Counter()
            for p in mine:
                if p['other_text'] and any(p['run'] in G[g] for g in group_names):
                    k = p['other_text'].casefold()
                    seen.setdefault(k, p['other_text'])
                    count[k] += 1
            if count:
                line = 'Typed under Other: ' + ', '.join(f'{seen[k]} ({n})' for k, n in count.most_common())
                out.extend(dim('      ' + x) for x in textwrap.wrap(line, max(40, width - 6)))

    # Sources, devices, browsers
    w('')
    if visits is None:
        w(title('Where readers came from', width))
        w(dim('  ' + (hash_key if isinstance(hash_key, str) else 'Run with sudo to read Apache\'s log.')))
        return out

    by_hash = {}
    for ip in visits:
        by_hash[hmac.new(hash_key, ip.encode(), hashlib.sha256).hexdigest()[:16]] = ip
    window = datetime.timedelta(hours=notes_window[0])
    origin = {}
    for run, rs in run_rows.items():
        ip = by_hash.get(min(rs, key=lambda x: x['received_at'])['ip_hash'])
        if ip is None:
            origin[run] = ('Not in the log', 'Unknown', 'Unknown')
            continue
        t0 = datetime.datetime.fromisoformat(first[run])
        recent = [v for v in visits[ip] if t0 - window <= v[0] <= t0 + datetime.timedelta(seconds=5)]
        outside = [v for v in recent if host_of(v[1]) not in SITE_HOSTS]
        pick = (outside or recent or [None])[-1]
        if pick is None:
            origin[run] = ('Not in the log', 'Unknown', 'Unknown')
        else:
            src = source_name(ip, pick[1]) if outside else 'Inside the site'
            if src == 'Inside the site' and source_name(ip, '-') != 'No referrer':
                src = source_name(ip, '-')
            origin[run] = (src, device_name(pick[2]), browser_name(pick[2]))

    for idx, heading in ((0, 'Where readers came from (per run, from Apache\'s log)'),
                         (1, 'Devices (per run)'), (2, 'Browsers (per run)')):
        w(title(heading, width))
        w(header())
        by = {g: Counter(origin[run][idx] for run in G[g]) for g in group_names}
        tt = {g: sum(by[g].values()) for g in group_names}
        order = Counter()
        for g in group_names:
            order.update(by[g])
        names = [k for k, _ in order.most_common()]
        tail = [k for k in ('Inside the site', 'Not in the log', 'Unknown') if k in names]
        for k in [k for k in names if k not in tail] + tail:
            w(row(k, [cell(by[g][k], tt[g]) for g in group_names]))
        w('')
    w(dim('  Source: the referrer of the last page load from outside the site, by the run\'s address, in the'))
    w(dim(f'  {notes_window[0]:g} hours before its first answer. "No referrer" is a click from a chat or phone app, or a'))
    w(dim('  typed address. "Inside the site": only pages of this site in that window.'))
    return out


notes_window = [6.0]


def main():
    global COLOR
    ap = argparse.ArgumentParser(description='Side-by-side quiz report, set-aside runs included. Read-only.')
    ap.add_argument('--by', choices=sorted({q for spec in QUIZZES.values() for q in spec.get('poll', ())}),
                    help='columns by an exit poll question, instead of by time')
    ap.add_argument('--split', help='UTC, like 2026-12-11T22:00: Before ends, Since begins')
    ap.add_argument('--add-from', metavar='PATH', help='another database (a backup) to add rows from')
    ap.add_argument('--quiz', help='one quiz slug (default: all)')
    ap.add_argument('--tz', default='America/Chicago')
    ap.add_argument('--day', help='the day the Today column shows, like 2026-12-12 (default: today)')
    ap.add_argument('--logs', default=DEFAULT_LOGS)
    ap.add_argument('--window-hours', type=float, default=6.0)
    ap.add_argument('--no-color', action='store_true')
    ap.add_argument('--color', action='store_true', help='colors even when piped (for less -R)')
    ap.add_argument('--db', default=os.environ.get('DB_PATH', DEFAULT_DB))
    args = ap.parse_args()
    if args.by and args.split:
        ap.error('--by and --split each choose the columns: use one of them')

    COLOR = (sys.stdout.isatty() or args.color) and not args.no_color
    notes_window[0] = args.window_hours
    tz = ZoneInfo(args.tz)

    for p in (args.db, args.add_from):
        if p and not os.path.exists(p):
            sys.exit(f'no database at {p}')

    # As root: the config and the logs first, then become the database's owner.
    config = read_config(os.environ.get('CONFIG_FILE', DEFAULT_CONFIG))
    secret = os.environ.get('RATING_IP_HASH_SECRET') or config.get('RATING_IP_HASH_SECRET', '')
    visits, why = None, None
    if not secret:
        why = 'No RATING_IP_HASH_SECRET readable, so runs can\'t be matched to Apache\'s log. Run with sudo.'
    else:
        visits, why = read_logs(args.logs)
        if visits is None:
            why = (why or '') + ' Run with sudo to read Apache\'s log.'
    drop_to_owner(args.db)
    hash_key = secret.encode() if visits is not None else why

    split = None
    if args.split:
        split = datetime.datetime.fromisoformat(args.split)
        if split.tzinfo is None:
            split = split.replace(tzinfo=datetime.timezone.utc)
    today = datetime.date.fromisoformat(args.day) if args.day else datetime.datetime.now(tz).date()

    def at(ts):
        return datetime.datetime.fromisoformat(ts)

    if split:
        group_names = ['Before', 'Since', 'All', 'Today']
        groups = {
            'Before': lambda run, t: at(t) < split,
            'Since': lambda run, t: at(t) >= split,
            'All': lambda run, t: True,
            'Today': lambda run, t: at(t).astimezone(tz).date() == today,
        }
    else:
        group_names = ['All', 'Today']
        groups = {'All': lambda run, t: True, 'Today': lambda run, t: at(t).astimezone(tz).date() == today}

    width = 2 + LABEL_W + CELL_W * len(group_names)
    slugs = [args.quiz] if args.quiz else list(QUIZZES)
    for slug in slugs:
        if slug not in QUIZZES:
            sys.exit(f'unknown quiz {slug!r}')
        spec = QUIZZES[slug]
        if args.by and args.by not in spec.get('poll', ()):
            if args.quiz:
                sys.exit(f'{slug} has no exit poll question {args.by!r}')
            continue
        rows = load(args.db, slug)
        notes = []
        if split:
            local = split.astimezone(tz)
            notes.append(f'Before / Since split at {split:%b %d, %Y %H:%M} UTC '
                         f'({local:%b %d %-I:%M %p} {local.tzname()}). Since includes runs set aside.')
        if args.by:
            questions, answers = poll_names(slug)
            counted = counted_runs(rows)
            gave = {p['run']: p['choice'] for p in rows['quiz_polls']
                    if p['question'] == args.by and p['run'] in counted}
            groups = {answers.get((args.by, c), c)[:CELL_W - 1]: (lambda run, t, c=c: gave.get(run) == c)
                      for c in spec['poll'][args.by]['choices']}
            group_names = list(groups)
            width = 2 + LABEL_W + CELL_W * len(group_names)
            notes.append(f'Columns: the exit poll\'s "{questions.get(args.by, args.by)}" ({args.by}). '
                         'Only runs that answered it, none set aside.')
        else:
            notes.append(f'Today = {today:%b %d, %Y}, {args.tz}.')
        notes.append('Real readers only; the page adds made-up results, this never does.')
        if args.add_from:
            extra = load(args.add_from, slug, aside_default='deleted, in backup')
            have_a = {(r['run'], r['question']) for r in rows['quiz_answers']}
            have_r = {r['run'] for r in rows['quiz_results']}
            add_a = [r for r in extra['quiz_answers'] if (r['run'], r['question']) not in have_a]
            add_r = [r for r in extra['quiz_results'] if r['run'] not in have_r]
            rows['quiz_answers'] += add_a
            rows['quiz_results'] += add_r
            runs_added = len({r['run'] for r in add_a + add_r})
            notes.append(f'Added from {os.path.basename(args.add_from)}: {runs_added:,} runs found only there '
                         f'({len(add_r):,} finished, {len(add_a):,} answers), shown as "deleted, in backup".')
        for line in report(slug, spec, rows, groups, group_names, visits, hash_key, tz, width, notes):
            print(line)
    print()


if __name__ == '__main__':
    main()
