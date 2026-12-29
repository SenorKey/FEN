#!/usr/bin/env python3
"""
Preside by Side — suggestion intake service.

POST /suggest      (JSON) -> append to SQLite queue, post Discord embed.
POST /suggest/case (JSON) -> corrections intake for the Case Chronicle.
POST /suggest/hire-me (JSON) -> the three questions at the foot of /hire-me/.
POST /suggest/quiz/start (JSON) -> a ticket for one go at a Case Chronicle
                             quiz, asked for when the reader presses Start.
POST /suggest/quiz/answer (JSON) -> one answer on a Case Chronicle quiz;
                             replies with how every reader has answered it.
POST /suggest/quiz/result (JSON) -> the reader type a finished quiz came to;
                             replies with how every finished quiz came out.
POST /suggest/quiz/poll (JSON) -> the exit poll beside a finished quiz's
                             result. Kept for the quiz report only.

Run under systemd; see preside-by-side-suggest.service. Apache reverse-
proxies /api/suggest on the public site to this service on localhost.

Config is loaded from the file at $CONFIG_FILE (set by the systemd unit
to /etc/preside-by-side/config.env). Keys:

    DISCORD_WEBHOOK_URL          required — suggestion-queue channel
    CASE_WEBHOOK_URL             optional — corrections channel for the
                                 Case Chronicle pages. Falls back to
                                 DOE_WEBHOOK_URL, then to
                                 DISCORD_WEBHOOK_URL, so the route works
                                 before a channel exists and the deployed
                                 config keeps working unchanged.
    DOE_WEBHOOK_URL              deprecated alias for CASE_WEBHOOK_URL,
                                 from when the Chronicle was one page.
    HIRE_ME_WEBHOOK_URL          optional — channel for answers to the
                                 questions on /hire-me/. Falls back to
                                 DISCORD_WEBHOOK_URL, so the route works
                                 on the config already deployed.
    LOG_WEBHOOK_URL              optional — alerts channel (separate webhook
                                 so it can be rotated independently of the
                                 suggestions one). If unset, Discord-bound
                                 alerts are silently disabled and the
                                 service still logs to journalctl as before.
    QUIZ_WEBHOOK_URL             optional — channel for finished Case
                                 Chronicle quizzes, one for every quiz (each
                                 line names its quiz). Falls back to
                                 LOG_WEBHOOK_URL, where they went before.
    QUIZ_WEBHOOK_URL_<QUIZ>      optional — a channel of one quiz's own, the
                                 quiz's slug in capitals with underscores
                                 (QUIZ_WEBHOOK_URL_DEPP_V_HEARD). That quiz's
                                 finishes go there instead of to
                                 QUIZ_WEBHOOK_URL's channel.
    DB_PATH                      default /var/lib/preside-by-side/suggestions.db
    LISTEN_HOST                  default 127.0.0.1
    LISTEN_PORT                  default 8787
    ALLOWED_ORIGIN               default https://frontendneeded.com
                                 comma-separated for multiple
    RATE_LIMIT_MAX / _WINDOW_SEC          per-IP submission ceiling
    GLOBAL_RATE_LIMIT_MAX / _WINDOW_SEC   service-wide submission ceiling
    ORIGIN_REJECT_THRESHOLD / _WINDOW_SEC origin-rejections from one IP
                                          before a probe alert fires
    RATING_LOG_ENRICH            add bar label + device summary to rating logs
    PRESIDENTS_DIR               override path to data/presidents/*.json
"""

import atexit
import datetime
import hashlib
import hmac
import json
import logging
import math
import os
import pathlib
import queue
import re
import secrets
import sqlite3
import sys
import threading
import time
from collections import deque
from urllib.parse import urlparse

import requests
from flask import Flask, abort, jsonify, request
from werkzeug.exceptions import HTTPException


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

WEBHOOK_URL = os.environ.get('DISCORD_WEBHOOK_URL')
if not WEBHOOK_URL:
    sys.exit('DISCORD_WEBHOOK_URL is required (set in CONFIG_FILE or environment)')

# Corrections on the Case Chronicle pages go to their own channel when one
# exists. Those pages invite disagreement about live, contested cases, so
# their traffic is worth keeping separable from the presidents queue — both
# to read and to rotate.
#
# One channel for every case rather than one per case: the embed title names
# the case, which is enough to read by, and a webhook per case would mean a
# new secret and a config deploy before a new page could accept anything.
# DOE_WEBHOOK_URL is still honoured so the config already on the box keeps
# working across this deploy.
CASE_WEBHOOK_URL = (os.environ.get('CASE_WEBHOOK_URL')
                    or os.environ.get('DOE_WEBHOOK_URL')
                    or WEBHOOK_URL)

# Answers to the three questions on /hire-me/. Their own channel if one is
# configured, the suggestions channel if not, for the same reason as above:
# the route should work on the config that is already on the box.
HIRE_ME_WEBHOOK_URL = os.environ.get('HIRE_ME_WEBHOOK_URL') or WEBHOOK_URL

DB_PATH = os.environ.get('DB_PATH', '/var/lib/preside-by-side/suggestions.db')
LISTEN_HOST = os.environ.get('LISTEN_HOST', '127.0.0.1')
LISTEN_PORT = int(os.environ.get('LISTEN_PORT', '8787'))
ALLOWED_ORIGINS = {
    o.strip()
    for o in os.environ.get('ALLOWED_ORIGIN', 'https://frontendneeded.com').split(',')
    if o.strip()
}

MAX_LENGTHS = {'president': 80, 'event': 200, 'source': 500, 'why': 600}

# The case-page form. `kind` is a closed set, so it is checked by membership
# rather than by length.
CASE_MAX_LENGTHS = {'detail': 1500, 'source': 500, 'alias': 40}
CASE_KINDS = ('missed', 'misrepresented', 'unfairly portrayed')

# Every page in the Case Chronicle, slug -> the name a correction arrives
# under. The page sends its slug and nothing else; the title comes from
# here, because the endpoint is public and the site's source is public with
# it, so a title the client chose is a title anyone can choose. An unknown
# slug is a 400 rather than a default: a correction filed against a case
# this service has never heard of is more likely a probe than a reader, and
# either way it should not land in the channel unlabelled.
#
# Adding a case: a row here, and the slug in data-case on the page.
CHRONICLE_CASES = {
    'doe-v-bonnell': 'Doe v. Bonnell',
    'depp-v-heard': 'Depp v. Heard',
    'commonwealth-v-clancy': 'Commonwealth v. Clancy',
    'people-v-mangione': 'People v. Mangione',
    'prosecutor-v-duterte': 'Prosecutor v. Duterte',
    'state-v-chauvin': 'State v. Chauvin',
    'south-africa-v-israel': 'South Africa v. Israel',
    'united-states-v-combs': 'United States v. Combs',
    'united-states-v-google': 'United States v. Google',
    'tiktok-v-garland': 'TikTok v. Garland',
    'gambia-v-myanmar': 'The Gambia v. Myanmar',
    'state-v-murdaugh': 'State v. Murdaugh',
    'commonwealth-v-read': 'Commonwealth v. Read',
    'graham-v-umg': 'Graham v. UMG',
    'lafferty-v-jones': 'Lafferty v. Jones',
    'lively-v-wayfarer': 'Lively v. Wayfarer',
    'trump-v-barbara': 'Trump v. Barbara',
    'united-states-v-abrego-garcia': 'United States v. Abrego Garcia',
    'musk-v-altman': 'Musk v. Altman',
    'state-v-robinson': 'State v. Robinson',
    'israel-palestine': 'Israel and Palestine (Restricted Section, Volume I)',
    'justinian': "Justinian's Wars (Restricted Section, Volume VI)",
}

# The three questions on /hire-me/. Every answer is one of a closed set, sent
# as its key; the words a reader saw are looked up here, so the channel never
# shows text the page did not offer. A question left alone arrives as '' and
# is stored as NULL. Changing an answer on the page means changing it here
# too, or the service will refuse it.
HIRE_ME_BEST = {
    'incisor': 'Incisor Trading',
    'chronicle': 'Case Chronicle',
    'pbs': 'Preside by Side',
    'trtbench': 'trtbench',
    'wfpc': 'WFPC',
    'tarella': 'Tarella Notes',
    'site': 'This site itself',
}
HIRE_ME_ROLE = {
    'automation': 'Automation',
    'software': 'Software',
    'support': 'Support',
    'systems': 'Systems or IT',
    'unsure': 'Not sure yet',
}
HIRE_ME_READER = {
    'recruiter': 'Recruiter',
    'manager': 'Hiring manager',
    'engineer': 'Engineer',
    'curious': 'Just looking',
}
# Which lens the page was on when the answers were sent. Context, not an
# answer: an unknown value is dropped rather than refused.
HIRE_ME_LENSES = ('automation', 'software', 'support', 'all')
HIRE_ME_NOTE_MAX = 600

# The Case Chronicle quizzes: every question and reader type a quiz page may
# send, in page order. They live in quizzes.py, beside this file, so that
# quiz_stats.py reads the same list.
from quizzes import QUIZZES, QUIZ_CHOICES  # noqa: E402

# An optional review of quiz runs: quiz_review.py beside this file, if the
# machine has one. It is kept out of the repository (.gitignore), so a
# checkout without it runs every quiz unreviewed. Its judge(rows, finished,
# quiz=slug) gets a run's answers so far, oldest first, each a dict of
# received_at, question, choice, click_dx, click_dy, click_fx, click_fy,
# click_trusted, ticket and started_at (see the quiz_answers columns
# below), and the quiz they belong to (an older copy without quiz= is
# called without it), and returns a short reason to set the run aside, or
# None. The reason may carry a .note, a line saying what was seen (a str
# subclass, so a reason with a note is still a plain reason to code that
# reads none). A run set aside is answered exactly as any other, with its
# own picks in its numbers, and left out of everyone else's. Loaded after
# the config file, so it can read its settings from the environment.
try:
    import quiz_review as _quiz_review  # noqa: E402
except ModuleNotFoundError:
    _quiz_review = None
except Exception as _exc:  # a broken file must not keep the service down
    sys.stderr.write(f'quiz_review.py failed to load, quizzes run unreviewed: {_exc!r}\n')
    _quiz_review = None

# A run is one go at a quiz in one browser tab. The page makes up the id and
# keeps it in sessionStorage; it lets an answer sent twice (a reload, a flaky
# connection) count once, while a reader who takes it again counts again.
_QUIZ_RUN_RE = re.compile(r'^[0-9a-f]{16,32}$')
# A ticket is what /suggest/quiz/start hands the page for a run when the
# reader presses Start: the time it was given, in milliseconds since 1970,
# and a signature over the quiz, the run and that time, made with a key
# only this service knows. The page sends it back with every answer and
# the result. Nothing is stored when one is given: a ticket is checked by
# signing again and comparing, so any worker can check any other's.
_QUIZ_TICKET_RE = re.compile(r'^(\d{13})\.([0-9a-f]{32})$')
# The date the page's answer key is as of, kept with each answer so numbers
# from before a ruling changed an answer can be told from those after.
_QUIZ_KEY_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')

# What may be typed under Other in an exit poll: up to twenty plain letters,
# digits, spaces and . - _ ' / &, starting with a letter or a digit. Nothing
# it lets through can start a spreadsheet formula, carry a tag, ping anyone
# in Discord or hide a character. quiz.js holds the field to the same rule as
# it is typed, so the page never sends anything else, and text that breaks
# the rule was sent by hand: it is refused, and note_poll_tripwire() says so
# in the alerts channel. The two rules must match; change both together.
_POLL_TEXT_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9 .\-_'/&]{0,19}")
# At most one tripwire alert this often; the next one says how many it held.
POLL_TRIP_ALERT_SEC = 600

# Fewer answers than this and the reply carries the total only, not the
# split, so the first handful of readers don't read as "100% said yes".
QUIZ_MIN_DISPLAY = int(os.environ.get('QUIZ_MIN_DISPLAY', '25'))
# One full quiz is twelve requests (a ticket, ten answers and a result),
# thirteen with its exit poll, and a reload sends a run's answers again, so the per-IP ceiling leaves room for a
# reader who reloads and retakes a good deal: a household behind one
# address included.
QUIZ_IP_MAX = int(os.environ.get('QUIZ_IP_MAX', '400'))
QUIZ_IP_WINDOW_SEC = int(os.environ.get('QUIZ_IP_WINDOW_SEC', '86400'))
QUIZ_GLOBAL_MAX = int(os.environ.get('QUIZ_GLOBAL_MAX', '600'))
QUIZ_GLOBAL_WINDOW_SEC = int(os.environ.get('QUIZ_GLOBAL_WINDOW_SEC', '60'))
# Each finished quiz is a line in Discord (its own QUIZ_WEBHOOK_URL_<QUIZ>
# channel, else QUIZ_WEBHOOK_URL's, else the alerts one), the way each rating is. Answers never are: ten lines a
# reader would bury everything else. A run set aside is a line too, ending
# in its reason, so the channel shows all the traffic, counted or not.
QUIZ_LOG_TO_DISCORD = os.environ.get(
    'QUIZ_LOG_TO_DISCORD', '1'
).strip().lower() not in ('0', 'false', 'no', '')

# What /suggest/doe means. The Chronicle's first page shipped on that route
# and may still be in a cache or a bookmark somewhere, so it keeps working
# and keeps meaning the one case it could ever have meant. Nothing else gets
# that default: see the note at the top of suggest_case.
LEGACY_DOE_PATH = '/suggest/doe'
LEGACY_DOE_SLUG = 'doe-v-bonnell'

# Per-IP rolling-window rate limit. The browser-side cooldown is cosmetic
# (curl ignores it), so this is the real ceiling against scripted spam.
RATE_LIMIT_MAX = int(os.environ.get('RATE_LIMIT_MAX', '10'))
RATE_LIMIT_WINDOW_SEC = int(os.environ.get('RATE_LIMIT_WINDOW_SEC', '3600'))

# Global rolling-window ceiling across all IPs. The per-IP cap alone can be
# defeated by a CGNAT crowd or a small VPN pool — 1000 unique IPs each sending
# RATE_LIMIT_MAX still floods the Discord queue. This second gate caps the
# total submissions the service will accept per window, so a coordinated
# brigade is bounded by *one* number regardless of how many IPs they spread
# across. The on-disk queue is unaffected; rejected requests never insert.
GLOBAL_RATE_LIMIT_MAX = int(os.environ.get('GLOBAL_RATE_LIMIT_MAX', '60'))
GLOBAL_RATE_LIMIT_WINDOW_SEC = int(os.environ.get('GLOBAL_RATE_LIMIT_WINDOW_SEC', '3600'))

# Probe alert — fire one WARNING per IP per window when origin rejections
# from that IP exceed the threshold. Below threshold is uninteresting
# (curl smoke tests, misconfigured staging hosts); above threshold looks
# like someone is fuzzing the endpoint.
ORIGIN_REJECT_THRESHOLD = int(os.environ.get('ORIGIN_REJECT_THRESHOLD', '20'))
ORIGIN_REJECT_WINDOW_SEC = int(os.environ.get('ORIGIN_REJECT_WINDOW_SEC', '3600'))

LOG_WEBHOOK_URL = os.environ.get('LOG_WEBHOOK_URL', '').strip()

# --- Severity ratings (/rate, /ratings/<president>) ------------------------
#
# A user can rate any bar 1–10. The displayed average uses only the latest
# vote per (bar_id, ip_hash), so a user changing their mind doesn't get to
# count their old vote AND their new one.
#
# Three ceilings, in increasing order of how-determined-an-attacker-must-be:
#
#   (a) per (bar, IP) per RATING_BAR_IP_WRITE_WINDOW_SEC: max
#       RATING_BAR_IP_WRITES writes. Default = 2 per 24h, giving the user
#       one initial vote + one change-of-mind per day.
#   (b) per IP per RATING_IP_WINDOW_SEC: max RATING_IP_MAX votes. Caps a
#       single person carpet-bombing every bar in the dataset.
#   (c) global per RATING_GLOBAL_WINDOW_SEC: max RATING_GLOBAL_MAX votes
#       service-wide. Mirrors the /suggest global gate — protects against
#       CGNAT/VPN-pool brigades that defeat per-IP limits.
#
# Anything past (a)/(b)/(c) is rejected with 429. The user sees nothing
# special — same response shape as success — so probes can't tune their
# rate against the visible error.
#
# Quarantine: separate from the ceilings. If a single bar receives
# RATING_BURST_THRESHOLD votes from distinct ip_hashes within
# RATING_BURST_WINDOW_SEC, every rating arriving on that bar for the next
# RATING_BURST_SUPPRESS_SEC is stored with quarantined=1 (audit trail,
# attackers can't probe what made it through) and excluded from the
# computed average. One Discord WARN per trigger.
RATING_BAR_IP_WRITES = int(os.environ.get('RATING_BAR_IP_WRITES', '2'))
RATING_BAR_IP_WRITE_WINDOW_SEC = int(os.environ.get('RATING_BAR_IP_WRITE_WINDOW_SEC', '86400'))
RATING_IP_MAX = int(os.environ.get('RATING_IP_MAX', '40'))
RATING_IP_WINDOW_SEC = int(os.environ.get('RATING_IP_WINDOW_SEC', '86400'))
RATING_GLOBAL_MAX = int(os.environ.get('RATING_GLOBAL_MAX', '60'))
RATING_GLOBAL_WINDOW_SEC = int(os.environ.get('RATING_GLOBAL_WINDOW_SEC', '60'))
RATING_BURST_THRESHOLD = int(os.environ.get('RATING_BURST_THRESHOLD', '8'))
RATING_BURST_WINDOW_SEC = int(os.environ.get('RATING_BURST_WINDOW_SEC', '60'))
RATING_BURST_SUPPRESS_SEC = int(os.environ.get('RATING_BURST_SUPPRESS_SEC', '1800'))

# Minimum number of (non-quarantined) votes before the public aggregate
# endpoint will report a bar's average. Default 1: the others' ratings
# view shows every bar that has any votes at all, with the vote count
# displayed alongside the average so a thin sample reads as one. Raise
# this if early-vote manipulation ever becomes a real problem.
RATING_MIN_DISPLAY = int(os.environ.get('RATING_MIN_DISPLAY', '1'))

# Stream each accepted rating to the alerts webhook (the LOG_WEBHOOK_URL
# channel). Default on. Set to 0/false to suppress — useful when a
# traffic spike would otherwise push genuinely-urgent alerts out of the
# bounded notify queue.
RATING_LOG_TO_DISCORD = os.environ.get(
    'RATING_LOG_TO_DISCORD', '1'
).strip().lower() not in ('0', 'false', 'no', '')

# Enrich each rating log line with extra context: a human-readable bar
# label and a parsed device/OS/browser summary. Default on. Both are
# local, cheap, and best-effort — a missing/unreadable JSON or an
# unrecognizable User-Agent just omits that piece; it never blocks or
# fails the vote. Set to 0 to fall back to the terse one-line format.
RATING_LOG_ENRICH = os.environ.get(
    'RATING_LOG_ENRICH', '1'
).strip().lower() not in ('0', 'false', 'no', '')

# Where the per-president bar JSON lives, for bar_id -> shortLabel lookups.
# Same resolution as backfill_bar_ids.py: <repo>/data/presidents. The
# deployed service is --chdir'd into <repo>/server, so this sibling dir is
# present and readable (ProtectSystem=strict mounts it read-only, which is
# all a label lookup needs). Override with PRESIDENTS_DIR if layout differs.
PRESIDENTS_DIR = pathlib.Path(
    os.environ.get('PRESIDENTS_DIR')
    or pathlib.Path(__file__).resolve().parent.parent / 'data' / 'presidents'
)

# HMAC key for hashing IPs in the ratings table. Set in config.env. If
# unset, a per-process random key is generated and a WARN is logged —
# the service still works but the hash changes across restarts (which
# loosens rate limits temporarily; data stays consistent because the
# UNIQUE(bar_id, ip_hash) just sees new hashes as new IPs).
_RATING_IP_HASH_SECRET = os.environ.get('RATING_IP_HASH_SECRET', '').strip()
if not _RATING_IP_HASH_SECRET:
    _RATING_IP_HASH_SECRET = secrets.token_hex(32)
    _ip_hash_secret_ephemeral = True
else:
    _ip_hash_secret_ephemeral = False
_RATING_IP_HASH_KEY = _RATING_IP_HASH_SECRET.encode('utf-8')
# The key quiz tickets are signed with, made from the same secret so there
# is no second one to set. Without the secret each worker makes up its own
# key, and a ticket from one worker reads as forged on the other.
_QUIZ_TICKET_KEY = hmac.new(_RATING_IP_HASH_KEY, b'quiz-ticket', hashlib.sha256).digest()

# Format the ID backfill script writes: 10 chars from a 32-char
# unambiguous alphabet. Used to validate inbound bar_id values so we
# never insert garbage that could never have come from our own JSON.
_BAR_ID_RE = re.compile(r'^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$')

# President slug as it appears in data/presidents/<slug>.json. Letters
# only (kept narrow on purpose); used to validate the path segment on
# the public /ratings/<president> endpoint.
_PRESIDENT_RE = re.compile(r'^[A-Za-z]{1,40}$')

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
log = logging.getLogger('suggest')

# Dedicated logger for Discord-bound alerts. Keeping these on their own
# logger means routine INFO chatter (per-request validation rejections,
# queued-suggestion lines) stays in journalctl and only the events we
# explicitly route here reach Discord — even if someone later raises the
# root log level. propagate=True so journalctl still gets them too.
notify = logging.getLogger('preside.notify')
notify.setLevel(logging.INFO)
notify.propagate = True


# --- Discord log handler ----------------------------------------------------

class DiscordWebhookHandler(logging.Handler):
    """Async log handler that POSTs records to a Discord webhook as embeds.

    Design notes:

      * Records go onto a bounded queue. On overflow we drop the oldest
        entry to make room — during an error storm the latest record is
        usually the most diagnostic, and journalctl still has the full
        history. The Discord channel is for "look at this now", not
        forensic replay.

      * A single daemon worker thread drains the queue, lingering briefly
        after the first record so a burst of N events coalesces into one
        embed with N fields instead of N separate POSTs. Discord webhooks
        are capped at ~30 req/min; coalescing keeps us comfortably under.

      * 429 responses honor Retry-After so we don't get the webhook
        kicked by Discord during a sustained incident.

      * All network failures are swallowed — the local stderr/journald
        handler from logging.basicConfig is the source of truth for what
        actually happened. Logging must never become a way for a Discord
        outage to surface as a service error.
    """

    COLOR_INFO = 0x4F8FCB     # blue   — service start/stop, healthy events
    COLOR_WARN = 0xE5A93B     # gold   — probe alerts, rate trips, retries
    COLOR_ERROR = 0xCC3B3B    # red    — unhandled exceptions
    BATCH_MAX = 10            # Discord allows 25 fields; 10 stays readable
    BATCH_LINGER_SEC = 0.5
    QUEUE_MAX = 200
    HTTP_TIMEOUT = 5

    _STOP = object()  # sentinel pushed by close() to drain the worker

    def __init__(self, webhook_url, username='Preside Logs'):
        super().__init__(level=logging.INFO)
        # Default Formatter appends the traceback when exc_info is set,
        # so notify.exception(...) calls land in Discord with the stack.
        self.setFormatter(logging.Formatter('%(message)s'))
        self._url = webhook_url
        self._username = username
        self._q = queue.Queue(maxsize=self.QUEUE_MAX)
        self._thread = threading.Thread(
            target=self._worker, name='discord-log', daemon=True,
        )
        self._thread.start()

    def emit(self, record):
        try:
            self._q.put_nowait(record)
        except queue.Full:
            # Drop oldest to make room. Two get/put attempts so a racing
            # worker drain doesn't leave us silently dropping the new one.
            try:
                self._q.get_nowait()
            except queue.Empty:
                pass
            try:
                self._q.put_nowait(record)
            except queue.Full:
                pass

    def close(self):
        try:
            self._q.put_nowait(self._STOP)
        except queue.Full:
            pass
        self._thread.join(timeout=3)
        super().close()

    def _worker(self):
        while True:
            first = self._q.get()
            if first is self._STOP:
                return
            batch = [first]
            deadline = time.monotonic() + self.BATCH_LINGER_SEC
            while len(batch) < self.BATCH_MAX:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                try:
                    item = self._q.get(timeout=remaining)
                except queue.Empty:
                    break
                if item is self._STOP:
                    self._send(batch)
                    return
                batch.append(item)
            self._send(batch)

    def _send(self, records):
        if not records:
            return
        worst = max(r.levelno for r in records)
        if worst >= logging.ERROR:
            color = self.COLOR_ERROR
        elif worst >= logging.WARNING:
            color = self.COLOR_WARN
        else:
            color = self.COLOR_INFO

        fields = []
        for r in records:
            msg = self.format(r)
            # Discord caps field values at 1024 chars. Tracebacks blow
            # past that easily; keep the head so the failure location is
            # visible and trust journalctl for the tail.
            if len(msg) > 1024:
                msg = msg[:1021] + '...'
            fields.append({
                'name': r.levelname,
                'value': msg or '(no message)',
                'inline': False,
            })

        title = ('%d events' % len(records)) if len(records) > 1 else 'Log event'
        payload = {
            'username': self._username,
            'embeds': [{
                'title': title,
                'color': color,
                'fields': fields,
                'timestamp': datetime.datetime.now(datetime.timezone.utc).isoformat(),
            }],
        }
        try:
            resp = requests.post(self._url, json=payload, timeout=self.HTTP_TIMEOUT)
            if resp.status_code == 429:
                # Discord asks us to back off. Sleep for the suggested
                # window (capped) before pulling the next batch.
                retry = 1.0
                try:
                    retry = float(resp.headers.get('Retry-After', '1'))
                except (TypeError, ValueError):
                    pass
                time.sleep(min(max(retry, 0.0), 30.0))
        except Exception:
            # Local handler still has it — never surface to the caller.
            pass


if LOG_WEBHOOK_URL:
    _discord_handler = DiscordWebhookHandler(LOG_WEBHOOK_URL)
    notify.addHandler(_discord_handler)
    # Best-effort flush on process exit so the "service stopping" event
    # we emit from atexit actually leaves the queue before we die.
    atexit.register(_discord_handler.close)
else:
    log.info('LOG_WEBHOOK_URL not set — Discord alerts disabled')

# Finished quizzes get their own channel when one is set, so a busy evening
# on a quiz doesn't bury the service alerts. Their own logger, so nothing
# else reaches that channel; it still propagates to journalctl. Without the
# setting they go to the alerts channel, as before. Quiz warnings (a rate
# limit tripped) stay with the alerts either way: they are about the service.
def _quiz_channel(name, url):
    lg = logging.getLogger(name)
    lg.setLevel(logging.INFO)
    lg.propagate = True
    handler = DiscordWebhookHandler(url, username='Case Chronicle Quiz')
    lg.addHandler(handler)
    atexit.register(handler.close)
    return lg


QUIZ_WEBHOOK_URL = os.environ.get('QUIZ_WEBHOOK_URL', '').strip()
quiz_notify = _quiz_channel('chronicle.quiz', QUIZ_WEBHOOK_URL) if QUIZ_WEBHOOK_URL else notify

# A quiz can also have a channel of its own: QUIZ_WEBHOOK_URL_ and its slug
# in capitals, dashes as underscores (QUIZ_WEBHOOK_URL_DEPP_V_HEARD). Its
# finishes go there and nowhere else; a quiz without one uses quiz_notify.
# The logger is named beside chronicle.quiz, not under it, so a line for
# one channel never travels up into the shared one.
quiz_notify_for = {}
for _slug in QUIZZES:
    _url = os.environ.get('QUIZ_WEBHOOK_URL_' + _slug.upper().replace('-', '_'), '').strip()
    if _url:
        quiz_notify_for[_slug] = _quiz_channel('chronicle.quiz-' + _slug, _url)


# --- Helpers ----------------------------------------------------------------

# ASCII control chars (incl. NUL, \r, \n, \t) never appear in legitimate
# single-line <input> submissions — browsers strip them. Scrubbing them
# defangs log-injection and avoids weird display in any downstream consumer.
_CTRL_RE = re.compile(r'[\x00-\x1f\x7f]')

# Discord renders markdown in embed field values, including [text](url).
# We escape the metachars so attacker-controlled fields render literally in
# the queue channel instead of as clickable phishing links.
_DISCORD_MD_RE = re.compile(r'([\\`*_~|\[\]()>])')

# All rate-limit / burst-suppression state below is per-process and shared
# only across threads in this process — the deques live in module-level
# memory and the threading.Lock()s serialize access within the process.
# That means the configured ceilings ONLY hold if the service runs as a
# single gunicorn worker (use --threads for concurrency). The systemd
# unit pins --workers 1 --threads 4 for exactly this reason. Bumping
# --workers to N silently multiplies every ceiling here (per-IP, global,
# rating, burst threshold) by N because each worker tracks state
# independently — don't do it without moving this state to Redis/SQLite
# or putting a sticky-by-IP layer in front of gunicorn.
_rate_lock = threading.Lock()
_rate_buckets = {}  # ip -> deque[float] of monotonic timestamps
_global_bucket = deque()  # monotonic timestamps of accepted submissions

# Rating-specific rate-limit state. Separate from the /suggest gates so a
# noisy ratings flood can't starve the suggest channel and vice versa.
# Same single-worker assumption as the suggest gates above.
_rating_rate_lock = threading.Lock()
_rating_ip_buckets = {}      # ip -> deque[float]
_rating_global_bucket = deque()

# Quiz rate-limit state, apart from both of the above for the same reason.
_quiz_rate_lock = threading.Lock()
_quiz_ip_buckets = {}        # ip_hash -> deque[float]
_quiz_global_bucket = deque()

# When the last exit poll tripwire alert went out (monotonic, None for never)
# and how many have been held back since. See note_poll_tripwire().
_poll_trip_lock = threading.Lock()
_poll_trip = {'last': None, 'held': 0}

# Per-bar burst tracker. Each entry holds a deque of (ts, ip_hash) tuples
# for recent votes on that bar, and a `suppress_until` timestamp; while
# suppress_until is in the future, every incoming vote on that bar lands
# with quarantined=1 and is invisible to the average.
_burst_lock = threading.Lock()
_burst_state = {}  # bar_id -> {'events': deque[(ts, ip_hash)], 'suppress_until': float}

# Per-IP origin-rejection tracking. Buckets hold timestamps of recent
# rejections; the *_alerted dict remembers when we last fired an alert
# for that IP so we don't spam Discord every request once an IP crosses
# the threshold — one alert per IP per window is enough signal.
_origin_lock = threading.Lock()
_origin_buckets = {}
_origin_alerted = {}

# Bar-label cache: president slug -> {bar_id: shortLabel}. The JSON files
# are static curated content, so we load each president once and keep it.
# Bounded by the number of president files (~dozens).
_label_lock = threading.Lock()
_label_cache = {}


def clean_input(s):
    """Trim whitespace and strip ASCII control chars from user-supplied text.

    A value that is not a string is treated as absent rather than coerced.
    A JSON body holds whatever the sender chose to put in it, and
    {"detail": [1]} is not a detail — str() would file it as the literal
    text "[1]". Returning '' hands it to the same empty-field check an
    omitted field gets, so the wrong type earns the route's ordinary 400
    instead of a TypeError, a 500, and a traceback in the alerts channel.
    """
    if not isinstance(s, str) or not s:
        return ''
    return _CTRL_RE.sub(' ', s).strip()


def honeypot_filled(data):
    """Whether the hidden decoy field was filled in."""
    website = data.get('website')
    if isinstance(website, str):
        return bool(clean_input(website))
    return website is not None


def json_body():
    """The request's JSON object, or an empty one.

    silent=True already turns malformed JSON into None. What it does not
    catch is a body that parses fine but is not an object — [1,2], "x", 7
    — which comes back as that value and has no .get, so the first field
    read is an AttributeError and a 500. Anything that is not an object
    is read as no fields supplied, which every route already knows how to
    refuse.
    """
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def escape_discord_md(s):
    """Backslash-escape Discord markdown metachars so values render as typed."""
    if not s:
        return s
    return _DISCORD_MD_RE.sub(r'\\\1', s)


def get_client_ip():
    """The address Apache saw, else the socket peer.

    Apache's mod_proxy appends the address it saw to X-Forwarded-For, so
    the last entry is the real one. Anything before it came in on the
    request and can be written by anyone: reading the first entry let one
    machine put a new address on every request and walk past every per-IP
    limit here. Same rule as client_ip() in hire-me/server/chat.py."""
    fwd = request.headers.get('X-Forwarded-For', '')
    return fwd.split(',')[-1].strip() if fwd else (request.remote_addr or '')


def bar_short_label(president, bar_id):
    """Curated shortLabel for (president, bar_id), or '' if the JSON can't
    be read or the id isn't present. Cached per president; the data files
    are static curated content (not user input), so a one-time load per
    slug is enough. Never raises — a missing/malformed file just yields ''
    and we log the id alone."""
    if not president or not bar_id or not _PRESIDENT_RE.match(president):
        return ''
    with _label_lock:
        labels = _label_cache.get(president)
    if labels is None:
        labels = {}
        try:
            with open(PRESIDENTS_DIR / (president + '.json'), encoding='utf-8') as f:
                for bar in json.load(f):
                    bid = bar.get('id')
                    if bid:
                        labels[bid] = (bar.get('shortLabel') or bar.get('title') or '')[:120]
        except Exception:
            # Missing/unreadable/malformed — cache the empty map so we don't
            # stat the file on every vote, and just log without a label.
            pass
        with _label_lock:
            _label_cache[president] = labels
    return labels.get(bar_id, '')


def parse_user_agent(ua):
    """Dependency-free UA summary -> 'Device · OS · Browser'. We emit only
    tokens we recognize (never the raw UA), so nothing user-controlled ever
    reaches the log line. Returns '' if nothing is recognizable."""
    if not ua:
        return ''
    s = ua.lower()
    if any(b in s for b in ('bot', 'crawl', 'spider', 'slurp')):
        device = 'Bot'
    elif 'ipad' in s or 'tablet' in s or ('android' in s and 'mobile' not in s):
        device = 'Tablet'
    elif 'mobi' in s or 'iphone' in s or 'ipod' in s or 'android' in s:
        device = 'Mobile'
    else:
        device = 'Desktop'

    if 'iphone' in s or 'ipad' in s or 'ipod' in s:
        osname = 'iOS'
    elif 'android' in s:
        osname = 'Android'
    elif 'windows' in s:
        osname = 'Windows'
    elif 'mac os' in s or 'macintosh' in s:
        osname = 'macOS'
    elif 'cros' in s:
        osname = 'ChromeOS'
    elif 'linux' in s:
        osname = 'Linux'
    else:
        osname = ''

    # Order matters: Edge/Opera/Chrome UAs all contain 'chrome'; iOS
    # browsers wrap WebKit and advertise 'safari' regardless of brand.
    if 'edg' in s:
        browser = 'Edge'
    elif 'opr' in s or 'opera' in s:
        browser = 'Opera'
    elif 'firefox' in s or 'fxios' in s:
        browser = 'Firefox'
    elif 'crios' in s or 'chrome' in s:
        browser = 'Chrome'
    elif 'safari' in s:
        browser = 'Safari'
    else:
        browser = ''

    return ' · '.join(p for p in (device, osname, browser) if p)


def note_origin_rejection(ip):
    """Record a bad-Origin rejection from `ip`. Return True iff this is
    the rejection that crossed (or re-crossed) the alert threshold and
    no alert has fired for this IP within the current window.

    Returning True at most once per IP per window keeps the Discord
    channel signal — "someone is probing the endpoint" — instead of
    flooding it with one ping per request once the threshold is met.
    """
    if not ip:
        return False
    now = time.monotonic()
    cutoff = now - ORIGIN_REJECT_WINDOW_SEC
    with _origin_lock:
        bucket = _origin_buckets.get(ip)
        if bucket is None:
            bucket = deque()
            _origin_buckets[ip] = bucket
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        bucket.append(now)

        # Opportunistic GC mirroring rate_limit_check — keeps both
        # dicts from growing unboundedly with one-shot visitors. A bucket
        # only empties when its own IP comes back, so ones whose newest
        # entry is already outside the window go too. Run before the
        # early returns below, or it would only run when an alert fires.
        if len(_origin_buckets) > 1024:
            for k in [k for k, v in _origin_buckets.items() if not v or v[-1] < cutoff]:
                del _origin_buckets[k]
                _origin_alerted.pop(k, None)

        if len(bucket) < ORIGIN_REJECT_THRESHOLD:
            return False

        last_alert = _origin_alerted.get(ip, 0.0)
        if last_alert >= cutoff:
            return False  # already alerted within the current window
        _origin_alerted[ip] = now
        return True


def rate_limit_check(ip):
    """Check both gates. Returns (ok, reason) — reason is 'global' or 'ip'
    when ok is False, so the caller can log which ceiling tripped.

    Global is checked first: if the channel is already at its ceiling, no
    individual IP — identifiable or not — gets through. Per-IP is only
    checked when we can identify the caller; unidentifiable callers still
    count against the global budget so they can't bypass it.
    """
    now = time.monotonic()
    with _rate_lock:
        # Global gate — bounds total Discord embeds per window regardless of
        # how many distinct IPs are submitting.
        global_cutoff = now - GLOBAL_RATE_LIMIT_WINDOW_SEC
        while _global_bucket and _global_bucket[0] < global_cutoff:
            _global_bucket.popleft()
        if len(_global_bucket) >= GLOBAL_RATE_LIMIT_MAX:
            return False, 'global'

        # Per-IP gate — only meaningful when we can identify the caller.
        if ip:
            ip_cutoff = now - RATE_LIMIT_WINDOW_SEC
            bucket = _rate_buckets.get(ip)
            if bucket is None:
                bucket = deque()
                _rate_buckets[ip] = bucket
            while bucket and bucket[0] < ip_cutoff:
                bucket.popleft()
            if len(bucket) >= RATE_LIMIT_MAX:
                return False, 'ip'
            bucket.append(now)
            # Opportunistic GC: drop empty buckets, and ones whose newest
            # entry is already outside the window (a bucket only empties
            # when its own IP comes back). Keeps the dict from growing
            # unboundedly with one-shot visitors.
            if len(_rate_buckets) > 1024:
                for k in [k for k, v in _rate_buckets.items() if not v or v[-1] < ip_cutoff]:
                    del _rate_buckets[k]

        # Both gates passed (or IP unknown with global headroom). Record the
        # submission against the global budget so it counts toward the cap.
        _global_bucket.append(now)
    return True, None


def hash_ip(ip):
    """Stable HMAC-SHA256 of an IP, truncated to 16 hex chars (64 bits).

    Truncation is fine — we never need to invert the hash, only group
    by it, and 64 bits is far more than enough to make per-IP collisions
    negligible at our scale. Storing the raw IP would be the simpler
    thing, but a long-lived ratings table with raw IPs is exactly the
    sort of data exposure to avoid by default.
    """
    if not ip:
        ip = ''
    return hmac.new(_RATING_IP_HASH_KEY, ip.encode('utf-8'), hashlib.sha256).hexdigest()[:16]


def rating_rate_limit_check(ip_hash):
    """Two-gate check for /rate. Returns (ok, reason). Mirrors the shape
    of rate_limit_check but with rating-specific buckets and windows so
    /suggest and /rate don't share a ceiling.
    """
    now = time.monotonic()
    with _rating_rate_lock:
        gcut = now - RATING_GLOBAL_WINDOW_SEC
        while _rating_global_bucket and _rating_global_bucket[0] < gcut:
            _rating_global_bucket.popleft()
        if len(_rating_global_bucket) >= RATING_GLOBAL_MAX:
            return False, 'global'

        if ip_hash:
            icut = now - RATING_IP_WINDOW_SEC
            bucket = _rating_ip_buckets.get(ip_hash)
            if bucket is None:
                bucket = deque()
                _rating_ip_buckets[ip_hash] = bucket
            while bucket and bucket[0] < icut:
                bucket.popleft()
            if len(bucket) >= RATING_IP_MAX:
                return False, 'ip'
            bucket.append(now)
            # Also drop buckets whose newest hit is past the window: a
            # bucket only empties when its own address comes back.
            if len(_rating_ip_buckets) > 4096:
                for k in [k for k, v in _rating_ip_buckets.items() if not v or v[-1] < icut]:
                    del _rating_ip_buckets[k]

        _rating_global_bucket.append(now)
    return True, None


def quiz_rate_limit_check(ip_hash):
    """Two-gate check for the quiz routes, the shape of the rating one with
    its own buckets and windows. Returns (ok, reason)."""
    now = time.monotonic()
    with _quiz_rate_lock:
        gcut = now - QUIZ_GLOBAL_WINDOW_SEC
        while _quiz_global_bucket and _quiz_global_bucket[0] < gcut:
            _quiz_global_bucket.popleft()
        if len(_quiz_global_bucket) >= QUIZ_GLOBAL_MAX:
            return False, 'global'

        if ip_hash:
            icut = now - QUIZ_IP_WINDOW_SEC
            bucket = _quiz_ip_buckets.get(ip_hash)
            if bucket is None:
                bucket = deque()
                _quiz_ip_buckets[ip_hash] = bucket
            while bucket and bucket[0] < icut:
                bucket.popleft()
            if len(bucket) >= QUIZ_IP_MAX:
                return False, 'ip'
            bucket.append(now)
            # A bucket only empties when its own address comes back, so
            # one-time visitors would never be pruned: drop any whose
            # newest hit is already outside the window as well.
            if len(_quiz_ip_buckets) > 4096:
                for k in [k for k, v in _quiz_ip_buckets.items() if not v or v[-1] < icut]:
                    del _quiz_ip_buckets[k]

        _quiz_global_bucket.append(now)
    return True, None


def note_poll_tripwire(slug, question, raw):
    """Say that text the quiz page can't send came in with an exit poll.

    Every one goes to the journal; Discord gets one per POLL_TRIP_ALERT_SEC
    at most, so whoever sent it can't flood the channel with it. What was
    sent is shown as ascii(), which spells out control and invisible
    characters, cut short, and escaped for Discord: it is hostile text by
    definition. The address is given in full, as the origin-probe alert
    does, so it can be looked up in Apache's log or blocked."""
    ip = get_client_ip()
    shown = ascii(raw[:60]) if isinstance(raw, str) else f'<{type(raw).__name__}>'
    where = ascii(str(question)[:20])
    log.info('quiz poll tripwire: %s/%s sent %s ip=%r', slug, where, shown, ip)
    now = time.monotonic()
    with _poll_trip_lock:
        last = _poll_trip['last']
        if last is not None and now - last < POLL_TRIP_ALERT_SEC:
            _poll_trip['held'] += 1
            return
        held, _poll_trip['held'] = _poll_trip['held'], 0
        _poll_trip['last'] = now
    notify.warning(
        'quiz poll tripwire: text the page cannot send, refused. %s, question %s, sent %s, ip=%s%s',
        slug, escape_discord_md(where), escape_discord_md(shown), escape_discord_md(ascii(ip[:60])),
        f' ({held} more since the last alert)' if held else '',
    )


def note_rating_and_check_burst(bar_id, ip_hash):
    """Record this vote on the per-bar burst tracker. Returns
    (quarantined, fired_alert). `quarantined` is True if the bar is
    currently inside a suppression window OR this vote crossed the
    burst threshold and *opened* a new window. `fired_alert` is True
    only on the transition into a new window — used by the caller to
    emit exactly one Discord WARN per trip.
    """
    now = time.monotonic()
    cutoff = now - RATING_BURST_WINDOW_SEC
    with _burst_lock:
        state = _burst_state.get(bar_id)
        if state is None:
            state = {'events': deque(), 'suppress_until': 0.0}
            _burst_state[bar_id] = state

        if state['suppress_until'] > now:
            # Still in a suppression window from a prior burst — don't
            # bother trimming the events deque (it's not informative
            # while suppressed). The new vote is quarantined silently.
            return True, False

        events = state['events']
        while events and events[0][0] < cutoff:
            events.popleft()
        events.append((now, ip_hash))

        distinct = {h for _, h in events}
        if len(distinct) >= RATING_BURST_THRESHOLD:
            state['suppress_until'] = now + RATING_BURST_SUPPRESS_SEC
            # Drop the events deque so a *second* burst after the
            # suppression window has to re-cross the threshold from
            # scratch; otherwise old events would still be in the deque
            # 30 min from now and re-trigger immediately on the first
            # legitimate vote.
            state['events'].clear()
            # Opportunistic GC to keep _burst_state bounded.
            if len(_burst_state) > 1024:
                stale = [k for k, s in _burst_state.items()
                         if not s['events'] and s['suppress_until'] < now]
                for k in stale:
                    del _burst_state[k]
            return True, True

        return False, False


def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    # synchronous is per-connection (not stored in the DB header like
    # journal_mode), so it has to be re-set every time. NORMAL is the
    # documented safe pairing with WAL: a power loss can lose the last
    # committed transaction but the database stays consistent.
    conn.execute('PRAGMA synchronous=NORMAL')
    return conn


pathlib.Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
with db() as conn:
    # WAL lets /ratings/<president> reads run concurrently with /rate
    # writes instead of blocking on the database-level write lock the
    # default "delete" journal mode takes. Persistent — written into
    # the DB header, so this PRAGMA only needs to run once ever, but
    # re-asserting it on every boot is cheap and self-documenting.
    conn.execute('PRAGMA journal_mode=WAL')
    # status lifecycle: pending -> processing -> reviewed | rejected | added
    # The local AI flips status as it works the queue; notes holds its findings.
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS suggestions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            received_at TEXT NOT NULL,
            president   TEXT NOT NULL,
            event       TEXT NOT NULL,
            source      TEXT,
            why         TEXT,
            user_agent  TEXT,
            ip          TEXT,
            status      TEXT NOT NULL DEFAULT 'pending',
            processed_at TEXT,
            notes       TEXT
        )
        """
    )
    conn.execute('CREATE INDEX IF NOT EXISTS idx_status ON suggestions(status)')

    # Severity ratings — one current row per (bar_id, ip_hash). Updates
    # to an existing row use ON CONFLICT to flip the rating, bump
    # updated_at, and increment write_count; the write_count guard in
    # the route enforces "max RATING_BAR_IP_WRITES per window".
    #
    # `quarantined=1` rows still live here (auditability) but are
    # excluded from the aggregate query that powers the public endpoint.
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS case_suggestions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            received_at TEXT NOT NULL,
            page        TEXT NOT NULL,
            kind        TEXT NOT NULL,
            detail      TEXT NOT NULL,
            source      TEXT,
            user_agent  TEXT,
            ip          TEXT,
            status      TEXT NOT NULL DEFAULT 'pending',
            processed_at TEXT,
            notes       TEXT,
            alias       TEXT
        )
        """
    )
    # The alias a reader asked to be credited by, if their correction makes
    # the page (added 2026-12-11). CREATE TABLE IF NOT EXISTS leaves a table
    # that already exists alone, so a database made before then gets the
    # column here. Harmless on every start after the first.
    if 'alias' not in {r['name'] for r in conn.execute('PRAGMA table_info(case_suggestions)')}:
        conn.execute('ALTER TABLE case_suggestions ADD COLUMN alias TEXT')

    # Answers from /hire-me/. One row a submission; any of the four may be
    # NULL, but never all of them (the route refuses an empty one).
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS hire_me_feedback (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            received_at TEXT NOT NULL,
            best        TEXT,
            role        TEXT,
            reader      TEXT,
            note        TEXT,
            lens        TEXT,
            user_agent  TEXT,
            ip          TEXT
        )
        """
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS ratings (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            received_at   TEXT    NOT NULL,
            updated_at    TEXT    NOT NULL,
            president     TEXT    NOT NULL,
            bar_id        TEXT    NOT NULL,
            rating        INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 10),
            ip_hash       TEXT    NOT NULL,
            user_agent    TEXT,
            write_count   INTEGER NOT NULL DEFAULT 1,
            quarantined   INTEGER NOT NULL DEFAULT 0,
            quarantine_reason TEXT,
            UNIQUE(bar_id, ip_hash)
        )
        """
    )
    conn.execute('CREATE INDEX IF NOT EXISTS idx_ratings_president ON ratings(president)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_ratings_president_bar ON ratings(president, bar_id)')

    # Append-only audit log — one row per accepted rating write (insert
    # OR update). The `ratings` table tracks the *current* state per
    # (bar_id, ip_hash); this table preserves every value ever submitted,
    # so we can later reconstruct how a bar's average moved over time or
    # see whether a specific (hashed) voter flipped their score.
    #
    # Silently-capped writes (third+ within the 24h per-(bar,IP) window)
    # do NOT land here — they never affected real state, and recording
    # them would inflate "user activity" with no-ops. Quarantined writes
    # DO land (quarantined=1) so a future de-quarantine pass can include
    # them retroactively.
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS ratings_history (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            happened_at   TEXT    NOT NULL,
            president     TEXT    NOT NULL,
            bar_id        TEXT    NOT NULL,
            rating        INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 10),
            ip_hash       TEXT    NOT NULL,
            action        TEXT    NOT NULL CHECK(action IN ('insert','update')),
            quarantined   INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    conn.execute('CREATE INDEX IF NOT EXISTS idx_history_bar_time ON ratings_history(bar_id, happened_at)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_history_president_time ON ratings_history(president, happened_at)')

    # Case Chronicle quizzes. One row per answer per run, and one row per
    # finished run, so a run sending the same answer twice is still one row.
    # key_version is the date the page's answer key was as of; it is not
    # part of what is counted, because what readers believed does not change
    # when a ruling does, but it is there to split the numbers by if a
    # question's wording ever has to change under the same id.
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS quiz_answers (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            received_at  TEXT NOT NULL,
            quiz         TEXT NOT NULL,
            key_version  TEXT,
            run          TEXT NOT NULL,
            question     TEXT NOT NULL,
            choice       TEXT NOT NULL CHECK(choice IN ('yes','unsure','no')),
            ip_hash      TEXT NOT NULL,
            UNIQUE(quiz, run, question)
        )
        """
    )
    conn.execute('CREATE INDEX IF NOT EXISTS idx_quiz_answers_q ON quiz_answers(quiz, question)')
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS quiz_results (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            received_at  TEXT NOT NULL,
            quiz         TEXT NOT NULL,
            key_version  TEXT,
            run          TEXT NOT NULL,
            label        TEXT NOT NULL,
            ip_hash      TEXT NOT NULL,
            UNIQUE(quiz, run)
        )
        """
    )
    conn.execute('CREATE INDEX IF NOT EXISTS idx_quiz_results_quiz ON quiz_results(quiz)')
    # Review columns, added on start for an existing database. click_dx and
    # click_dy: where the pick was pressed, in CSS pixels from the middle of
    # the answer pressed, as quiz.js sends it (NULL for a key, or a page that
    # sent none). click_fx and click_fy: the same press as a share of the
    # answer's width and height from its top left corner (0.5, 0.5 is dead
    # middle), so presses on screens of every size compare. click_trusted:
    # 1 if the browser says a person made the pick, 0 if a script on the
    # page did (NULL: not sent). ticket: 'ok', 'none' (the page sent none)
    # or 'bad' (one this service never gave), NULL on rows from before
    # tickets; started_at: when an 'ok' ticket was given, which is when the
    # reader pressed Start. quarantined: the run was set aside by the
    # review hook (_quiz_review below). Its rows are kept, with the reason
    # and a note on what was seen, but no count includes them.
    for table, cols in (
        ('quiz_answers', (('click_dx', 'REAL'), ('click_dy', 'REAL'),
                          ('quarantined', 'INTEGER NOT NULL DEFAULT 0'),
                          ('quarantine_reason', 'TEXT'),
                          ('click_fx', 'REAL'), ('click_fy', 'REAL'),
                          ('click_trusted', 'INTEGER'),
                          ('ticket', 'TEXT'), ('started_at', 'TEXT'),
                          ('quarantine_note', 'TEXT'))),
        ('quiz_results', (('quarantined', 'INTEGER NOT NULL DEFAULT 0'),
                          ('quarantine_reason', 'TEXT'),
                          ('ticket', 'TEXT'), ('started_at', 'TEXT'),
                          ('quarantine_note', 'TEXT'))),
    ):
        have = {r['name'] for r in conn.execute(f'PRAGMA table_info({table})')}
        for name, decl in cols:
            if name not in have:
                conn.execute(f'ALTER TABLE {table} ADD COLUMN {name} {decl}')
    # Exit polls: one row per question answered, none for one skipped.
    # other_text is what was typed under Other (_POLL_TEXT_RE). A poll
    # belongs to its run and says nothing of its own about the reader's
    # address or whether the run was set aside: both are read from the
    # run's quiz_results row, so a run set aside or released later takes
    # its poll along.
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS quiz_polls (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            received_at  TEXT NOT NULL,
            quiz         TEXT NOT NULL,
            run          TEXT NOT NULL,
            question     TEXT NOT NULL,
            choice       TEXT NOT NULL,
            other_text   TEXT CHECK(other_text IS NULL OR length(other_text) <= 20),
            UNIQUE(quiz, run, question)
        )
        """
    )
    # Reader types renamed on a quiz page keep their results. Doe's
    # "destiny-hater" became "burnt-bridge" on 2026-11-27. Harmless to run
    # on every start: once the rows are moved there is nothing to update.
    for quiz, old, new in (('doe-v-bonnell', 'destiny-hater', 'burnt-bridge'),):
        conn.execute('UPDATE quiz_results SET label=? WHERE quiz=? AND label=?',
                     (new, quiz, old))


app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 8 * 1024  # 8 KB cap on request bodies


@app.after_request
def _security_headers(response):
    # Apache adds its own defensive headers on the public path, but this
    # service is the actual origin — if anything ever bypasses the proxy
    # (misconfigured vhost, direct localhost curl from a compromised
    # neighbor, future deployment shape) the raw responses shouldn't be
    # the weak link. All four are cheap, well-supported, and safe for a
    # JSON-only API:
    #
    #   nosniff:   block MIME sniffing — our responses are application/json
    #              and shouldn't be reinterpreted as anything else.
    #   DENY:      a JSON endpoint has no legitimate framing use case;
    #              denying outright is stricter than SAMEORIGIN at no cost.
    #   no-referrer: this service never wants the caller's Referer leaked
    #              to anything downstream (none of our responses link out).
    #   CSP default-src 'none': belt-and-suspenders for the unlikely case
    #              a response is ever rendered as a document — nothing
    #              loads, nothing executes.
    response.headers.setdefault('X-Content-Type-Options', 'nosniff')
    response.headers.setdefault('X-Frame-Options', 'DENY')
    response.headers.setdefault('Referrer-Policy', 'no-referrer')
    response.headers.setdefault('Content-Security-Policy', "default-src 'none'")
    return response


def now_utc_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


@app.errorhandler(Exception)
def _on_unhandled(exc):
    """Last-ditch catcher for exceptions that escape the route handler.

    HTTPException subclasses (abort(403), 404 from no-route, etc.) are
    Flask raising on purpose; let those flow through with their intended
    status. Anything else is unexpected — log it with traceback and
    return a generic 500 so we don't leak internals.
    """
    if isinstance(exc, HTTPException):
        return exc
    notify.error('unhandled exception: %s', exc, exc_info=True)
    return jsonify(ok=False, error='internal error'), 500


# Startup announcement. Gunicorn forks one worker per --workers, and each
# worker imports this module separately — so a service with N workers
# will emit N "starting" events on boot. That's intentional: confirms
# every worker came up rather than just the first.
notify.info('service starting (pid=%d)', os.getpid())

if _ip_hash_secret_ephemeral:
    # WARN rather than INFO so it's visible in the alerts channel —
    # forgetting to set the secret silently weakens rate limits across
    # restarts and shouldn't be a silent failure.
    notify.warning(
        'RATING_IP_HASH_SECRET not set — using per-process random key. '
        'Rate limits will reset every restart. Set the env var in config.env.'
    )


@atexit.register
def _on_shutdown():
    # Fires on graceful exit (SIGTERM from systemd, Ctrl+C in dev). Not
    # guaranteed under SIGKILL — that's acceptable; the absence of a
    # "stopping" message after a "starting" is itself diagnostic.
    try:
        notify.info('service stopping (pid=%d)', os.getpid())
    except Exception:
        pass


@app.route('/suggest', methods=['POST'])
def suggest():
    # Origin check — same-origin browser POSTs include Origin. Curl / bots
    # that omit or spoof it to anything outside the allowlist get rejected.
    origin = request.headers.get('Origin', '')
    if origin not in ALLOWED_ORIGINS:
        probe_ip = get_client_ip()
        log.info('rejected: bad origin %r ip=%r', origin, probe_ip)
        if note_origin_rejection(probe_ip):
            notify.warning(
                'probe alert: %d+ origin rejections from %s in last hour '
                '(latest origin=%r)',
                ORIGIN_REJECT_THRESHOLD, probe_ip, origin[:120],
            )
        abort(403)

    ip = get_client_ip()
    ok, reason = rate_limit_check(ip)
    if not ok:
        log.info('rate limited (%s): ip=%r', reason, ip)
        if reason == 'global':
            # Brigade signal — the per-IP cap can be sailed past by a
            # CGNAT crowd / VPN pool, so the global trip is the one
            # worth waking a phone for. One ping per trip is enough;
            # subsequent global trips within the window will still fire
            # (no suppression here, by design — sustained pressure
            # should keep nudging).
            notify.warning(
                'global rate limit tripped (ip=%r, cap=%d/%ds)',
                ip, GLOBAL_RATE_LIMIT_MAX, GLOBAL_RATE_LIMIT_WINDOW_SEC,
            )
        return jsonify(ok=False, error='too many requests — try again later'), 429

    data = json_body()

    # Honeypot — silent 200 so bots can't tell they were caught. A string is
    # trimmed first, so an autofilled space is not a reader's submission
    # thrown away; anything that is not a string did not come from this form
    # at all, so it counts as filled.
    if honeypot_filled(data):
        log.info('honeypot hit from %r', ip)
        return jsonify(ok=True)

    president = clean_input(data.get('president'))
    event = clean_input(data.get('event'))
    source = clean_input(data.get('source'))
    why = clean_input(data.get('why'))

    if not president or not event:
        log.info('rejected: missing required fields (president=%r event=%r)', president[:30], event[:30])
        return jsonify(ok=False, error='president and event are required'), 400

    for name, val in (('president', president), ('event', event), ('source', source), ('why', why)):
        if len(val) > MAX_LENGTHS[name]:
            log.info('rejected: %s exceeds %d chars (len=%d)', name, MAX_LENGTHS[name], len(val))
            return jsonify(ok=False, error=f'{name} exceeds {MAX_LENGTHS[name]} chars'), 400

    if source:
        u = urlparse(source)
        if u.scheme not in ('http', 'https') or not u.netloc:
            log.info('rejected: invalid source URL %r', source[:100])
            return jsonify(ok=False, error='source must be a valid http(s) URL'), 400

    ua = request.headers.get('User-Agent', '')[:300]

    with db() as conn:
        cur = conn.execute(
            'INSERT INTO suggestions (received_at, president, event, source, why, user_agent, ip)'
            ' VALUES (?,?,?,?,?,?,?)',
            (now_utc_iso(), president, event, source or None, why or None, ua, ip),
        )
        sid = cur.lastrowid

    log.info('queued suggestion #%d (president=%r event=%r)', sid, president[:30], event[:40])

    # Best-effort Discord notify. The row is already durable on disk, so a
    # Discord outage must not surface as an error to the submitter.
    try:
        post_to_discord(sid, president, event, source, why)
    except Exception as exc:
        # Routed through notify (not log) so the *alerts* channel learns
        # the suggestions-channel webhook is broken. If both webhooks
        # share an outage, the alerts handler will silently drop and
        # journalctl is still the source of truth.
        notify.warning('discord notify failed for #%d: %s', sid, exc)

    return jsonify(ok=True)


@app.route('/suggest/case', methods=['POST'])
@app.route('/suggest/doe', methods=['POST'])
def suggest_case():
    """Corrections intake for the Case Chronicle pages.

    Which case a correction is about arrives as a slug in the body and is
    resolved against CHRONICLE_CASES; see the note there for why the page
    is not trusted to send its own title. /suggest/doe is the route the
    first case page shipped on, and is kept as an alias that means that
    case, so a cached copy of the old page still files correctly.

    Same gates as /suggest — origin allowlist, per-IP and global rate
    limits, honeypot — deliberately duplicated rather than factored out
    of the older route, so deploying this cannot change the behaviour of
    a path that is already working in production. Worth folding together
    once this one has run for a while.
    """
    origin = request.headers.get('Origin', '')
    if origin not in ALLOWED_ORIGINS:
        probe_ip = get_client_ip()
        log.info('rejected (case): bad origin %r ip=%r', origin, probe_ip)
        if note_origin_rejection(probe_ip):
            notify.warning(
                'probe alert: %d+ origin rejections from %s in last hour '
                '(latest origin=%r)',
                ORIGIN_REJECT_THRESHOLD, probe_ip, origin[:120],
            )
        abort(403)

    ip = get_client_ip()
    ok, reason = rate_limit_check(ip)
    if not ok:
        log.info('rate limited (case, %s): ip=%r', reason, ip)
        if reason == 'global':
            notify.warning(
                'global rate limit tripped on case intake (ip=%r, cap=%d/%ds)',
                ip, GLOBAL_RATE_LIMIT_MAX, GLOBAL_RATE_LIMIT_WINDOW_SEC,
            )
        return jsonify(ok=False, error='too many requests — try again later'), 429

    data = json_body()

    # Honeypot — same bargain as /suggest; see the note there.
    if honeypot_filled(data):
        log.info('honeypot hit (case) from %r', ip)
        return jsonify(ok=True)

    # Only a request that supplies no slug at all falls back, and only on the
    # alias, which predates slugs and can mean one case. A slug that is
    # present but unusable — the wrong type, or a name not in the book — is
    # refused, because filing it against whichever case happens to be first
    # would be worse than not filing it.
    if 'case' in data:
        slug = clean_input(data.get('case')).lower()
    elif request.path == LEGACY_DOE_PATH:
        slug = LEGACY_DOE_SLUG
    else:
        slug = ''

    case_name = CHRONICLE_CASES.get(slug)
    if case_name is None:
        log.info('rejected (case): unknown case %r', slug[:60])
        return jsonify(ok=False, error='unknown case'), 400

    kind = clean_input(data.get('kind')).lower()
    detail = clean_input(data.get('detail'))
    source = clean_input(data.get('source'))
    # Optional. Nothing shows it publicly: it is credited on a page only
    # when Key writes it there by hand, after reading it.
    alias = clean_input(data.get('alias'))

    if kind not in CASE_KINDS:
        log.info('rejected (case %s): bad kind %r', slug, kind[:40])
        return jsonify(ok=False, error='pick one of: %s' % ', '.join(CASE_KINDS)), 400

    if not detail:
        log.info('rejected (case %s): empty detail', slug)
        return jsonify(ok=False, error='tell me what to look at'), 400

    for name, val in (('detail', detail), ('source', source), ('alias', alias)):
        if len(val) > CASE_MAX_LENGTHS[name]:
            log.info('rejected (case %s): %s exceeds %d chars (len=%d)',
                     slug, name, CASE_MAX_LENGTHS[name], len(val))
            return jsonify(ok=False, error=f'{name} exceeds {CASE_MAX_LENGTHS[name]} chars'), 400

    if source:
        u = urlparse(source)
        if u.scheme not in ('http', 'https') or not u.netloc:
            log.info('rejected (case %s): invalid source URL %r', slug, source[:100])
            return jsonify(ok=False, error='source must be a valid http(s) URL'), 400

    ua = request.headers.get('User-Agent', '')[:300]

    with db() as conn:
        cur = conn.execute(
            'INSERT INTO case_suggestions (received_at, page, kind, detail, source, user_agent, ip, alias)'
            ' VALUES (?,?,?,?,?,?,?,?)',
            (now_utc_iso(), slug, kind, detail, source or None, ua, ip, alias or None),
        )
        sid = cur.lastrowid

    log.info('queued case correction #%d (case=%s kind=%r detail=%r)',
             sid, slug, kind, detail[:60])

    # The row is durable before this runs; a Discord outage must not reach
    # the submitter as an error.
    try:
        post_case_to_discord(sid, case_name, kind, detail, source, alias)
    except Exception as exc:
        notify.warning('discord notify failed for case #%d: %s', sid, exc)

    return jsonify(ok=True)


@app.route('/suggest/hire-me', methods=['POST'])
def suggest_hire_me():
    """The three questions at the foot of /hire-me/, and the optional note.

    Apache proxies /api/suggest by prefix, so this is reachable at
    /api/suggest/hire-me with no change to the proxy.

    Same gates as the two routes above (origin allowlist, per-IP and global
    rate limits, honeypot), duplicated again rather than shared, so that
    deploying this cannot change a path that is already working.
    """
    origin = request.headers.get('Origin', '')
    if origin not in ALLOWED_ORIGINS:
        probe_ip = get_client_ip()
        log.info('rejected (hire-me): bad origin %r ip=%r', origin, probe_ip)
        if note_origin_rejection(probe_ip):
            notify.warning(
                'probe alert: %d+ origin rejections from %s in last hour '
                '(latest origin=%r)',
                ORIGIN_REJECT_THRESHOLD, probe_ip, origin[:120],
            )
        abort(403)

    ip = get_client_ip()
    ok, reason = rate_limit_check(ip)
    if not ok:
        log.info('rate limited (hire-me, %s): ip=%r', reason, ip)
        if reason == 'global':
            notify.warning(
                'global rate limit tripped on hire-me intake (ip=%r, cap=%d/%ds)',
                ip, GLOBAL_RATE_LIMIT_MAX, GLOBAL_RATE_LIMIT_WINDOW_SEC,
            )
        return jsonify(ok=False, error='too many requests, try again later'), 429

    data = json_body()

    if honeypot_filled(data):
        log.info('honeypot hit (hire-me) from %r', ip)
        return jsonify(ok=True)

    best = clean_input(data.get('best')).lower()
    role = clean_input(data.get('role')).lower()
    reader = clean_input(data.get('reader')).lower()
    note = clean_input(data.get('note'))
    lens = clean_input(data.get('lens')).lower()

    # An answer is either absent or one of the ones on the page. Anything
    # else did not come from the form.
    for name, val, allowed in (('best', best, HIRE_ME_BEST),
                               ('role', role, HIRE_ME_ROLE),
                               ('reader', reader, HIRE_ME_READER)):
        if val and val not in allowed:
            log.info('rejected (hire-me): bad %s %r', name, val[:40])
            return jsonify(ok=False, error='that is not one of the answers'), 400

    if len(note) > HIRE_ME_NOTE_MAX:
        log.info('rejected (hire-me): note exceeds %d chars (len=%d)', HIRE_ME_NOTE_MAX, len(note))
        return jsonify(ok=False, error=f'the note is over {HIRE_ME_NOTE_MAX} characters'), 400

    if not (best or role or reader or note):
        log.info('rejected (hire-me): nothing answered')
        return jsonify(ok=False, error='pick an answer or leave a note'), 400

    if lens not in HIRE_ME_LENSES:
        lens = ''

    ua = request.headers.get('User-Agent', '')[:300]

    with db() as conn:
        cur = conn.execute(
            'INSERT INTO hire_me_feedback (received_at, best, role, reader, note, lens, user_agent, ip)'
            ' VALUES (?,?,?,?,?,?,?,?)',
            (now_utc_iso(), best or None, role or None, reader or None, note or None, lens or None, ua, ip),
        )
        sid = cur.lastrowid

    log.info('queued hire-me feedback #%d (best=%r role=%r reader=%r note=%r)',
             sid, best, role, reader, note[:60])

    # The row is durable before this runs; a Discord outage must not reach
    # the submitter as an error.
    try:
        post_hire_me_to_discord(sid, best, role, reader, note, lens)
    except Exception as exc:
        notify.warning('discord notify failed for hire-me #%d: %s', sid, exc)

    return jsonify(ok=True)


def _rating_log_head(president, bar_id, rating, action, quarantined, ip_hash, label=''):
    """Stable, greppable first line shared by the plain and enriched paths."""
    return 'rating: %s/%s%s score=%d (%s%s) ip=%s' % (
        president, bar_id,
        ' "%s"' % label if label else '',
        rating, action,
        ', QUARANTINED' if quarantined else '',
        ip_hash[:8],
    )


def _build_rating_log(president, bar_id, rating, action, quarantined, ip_hash, ua):
    """Multi-line enriched rating log: the greppable head plus a device
    line. Both enrichments are local, cheap, and best-effort (the helpers
    never raise) — a missing label or unrecognizable UA just shortens the
    message. Returns a single string ready to hand to a logger."""
    label = bar_short_label(president, bar_id)
    lines = [_rating_log_head(president, bar_id, rating, action, quarantined, ip_hash, label)]
    device = parse_user_agent(ua)
    if device:
        lines.append('• device: %s' % device)
    return '\n'.join(lines)


@app.route('/rate', methods=['POST'])
def rate():
    """Cast or update a single severity rating (1–10) for a bar.

    Body: {"president": "<slug>", "bar_id": "<10-char id>", "rating": 1..10}

    Returns {"ok": true} on success, on silent-discard (honeypot-style
    burst quarantine), and on per-(bar,ip) write limit hits — see below
    for why we don't surface those distinctly. Returns 400 on validation
    failure, 403 on bad origin, 429 on rate-limit trip.
    """
    origin = request.headers.get('Origin', '')
    if origin not in ALLOWED_ORIGINS:
        probe_ip = get_client_ip()
        log.info('rate: rejected bad origin %r ip=%r', origin, probe_ip)
        if note_origin_rejection(probe_ip):
            notify.warning(
                'probe alert: %d+ origin rejections from %s in last hour '
                '(latest origin=%r)',
                ORIGIN_REJECT_THRESHOLD, probe_ip, origin[:120],
            )
        abort(403)

    ip = get_client_ip()
    ip_hash = hash_ip(ip)

    ok, reason = rating_rate_limit_check(ip_hash)
    if not ok:
        log.info('rate: rate limited (%s) ip=%r', reason, ip)
        if reason == 'global':
            notify.warning(
                'ratings global rate limit tripped (cap=%d/%ds)',
                RATING_GLOBAL_MAX, RATING_GLOBAL_WINDOW_SEC,
            )
        return jsonify(ok=False, error='too many requests — try again later'), 429

    data = json_body()
    president = clean_input(data.get('president'))
    bar_id = clean_input(data.get('bar_id'))
    rating = data.get('rating')

    if not _PRESIDENT_RE.match(president or ''):
        return jsonify(ok=False, error='invalid president'), 400
    if not _BAR_ID_RE.match(bar_id or ''):
        return jsonify(ok=False, error='invalid bar_id'), 400
    try:
        rating = int(rating)
    except (TypeError, ValueError):
        return jsonify(ok=False, error='rating must be an integer 1..10'), 400
    if rating < 1 or rating > 10:
        return jsonify(ok=False, error='rating must be between 1 and 10'), 400

    quarantined, fired_alert = note_rating_and_check_burst(bar_id, ip_hash)
    if fired_alert:
        notify.warning(
            'ratings burst suppression engaged: bar_id=%s (>=%d distinct IPs in %ds); '
            'votes for this bar will be quarantined for the next %ds',
            bar_id, RATING_BURST_THRESHOLD, RATING_BURST_WINDOW_SEC,
            RATING_BURST_SUPPRESS_SEC,
        )

    ua = request.headers.get('User-Agent', '')[:300]
    now_iso = now_utc_iso()
    quarantine_reason = 'burst' if quarantined else None
    q_int = 1 if quarantined else 0

    with db() as conn:
        existing = conn.execute(
            'SELECT id, updated_at, write_count FROM ratings WHERE bar_id=? AND ip_hash=?',
            (bar_id, ip_hash),
        ).fetchone()

        action = None
        if not existing:
            # First-time vote for this (bar, ip). Each gunicorn worker
            # holds its own SQLite connection, so two simultaneous
            # first-time votes can both observe existing=None and both
            # try to INSERT — the second trips the UNIQUE(bar_id, ip_hash)
            # constraint. Catch that and re-read so the loser's vote
            # still lands via the UPDATE branch below.
            try:
                conn.execute(
                    'INSERT INTO ratings '
                    '(received_at, updated_at, president, bar_id, rating, ip_hash, '
                     'user_agent, write_count, quarantined, quarantine_reason) '
                    'VALUES (?,?,?,?,?,?,?,?,?,?)',
                    (now_iso, now_iso, president, bar_id, rating, ip_hash, ua,
                     1, q_int, quarantine_reason),
                )
                action = 'insert'
            except sqlite3.IntegrityError:
                existing = conn.execute(
                    'SELECT id, updated_at, write_count FROM ratings '
                    'WHERE bar_id=? AND ip_hash=?',
                    (bar_id, ip_hash),
                ).fetchone()

        if existing and action is None:
            # Existing vote — enforce the (bar, ip) write cap within
            # its rolling window before we'd UPDATE. Parsing the prior
            # ISO timestamp tells us whether the window has rolled over.
            try:
                prior_dt = datetime.datetime.fromisoformat(existing['updated_at'])
            except (TypeError, ValueError):
                prior_dt = None
            now_dt = datetime.datetime.now(datetime.timezone.utc)
            within_window = (
                prior_dt is not None
                and (now_dt - prior_dt).total_seconds() < RATING_BAR_IP_WRITE_WINDOW_SEC
            )
            if within_window and existing['write_count'] >= RATING_BAR_IP_WRITES:
                log.info('rate: per-(bar,ip) write cap hit bar_id=%s', bar_id)
                # Silent-success shape — the public response shouldn't
                # let a caller distinguish "got through" from "capped"
                # for the same reason the suggest honeypot is silent:
                # don't teach abusers what works. We do NOT log this to
                # ratings_history either: the write never landed, so
                # recording it would inflate user-activity metrics with
                # nothing-happened rows.
                return jsonify(ok=True)

            new_write_count = existing['write_count'] + 1 if within_window else 1
            conn.execute(
                'UPDATE ratings SET rating=?, updated_at=?, user_agent=?, '
                'write_count=?, quarantined=?, quarantine_reason=? WHERE id=?',
                (rating, now_iso, ua, new_write_count, q_int,
                 quarantine_reason, existing['id']),
            )
            action = 'update'

        # Append-only audit log. Inside the same `with` block so the
        # implicit commit covers both writes atomically — a power loss
        # mid-transaction can't produce a current-state row without its
        # matching history entry.
        conn.execute(
            'INSERT INTO ratings_history '
            '(happened_at, president, bar_id, rating, ip_hash, action, quarantined) '
            'VALUES (?,?,?,?,?,?,?)',
            (now_iso, president, bar_id, rating, ip_hash, action, q_int),
        )

    # Same message goes to journalctl always, and to the Discord alerts
    # channel when streaming is enabled. The greppable first line is stable
    # on both sinks: `rating: <pres>/<bar_id>[ "label"] score=<n>
    # (<action>[, QUARANTINED]) ip=<8 hex>`. Truncated ip_hash keeps the
    # embed compact while still letting us spot same-voter patterns.
    # Enrichment (bar label + device line) is local and cheap, so it runs
    # inline; RATING_LOG_ENRICH=0 falls back to the bare head.
    if RATING_LOG_ENRICH:
        event_msg = _build_rating_log(president, bar_id, rating, action, quarantined, ip_hash, ua)
    else:
        event_msg = _rating_log_head(president, bar_id, rating, action, quarantined, ip_hash)
    (notify.info if RATING_LOG_TO_DISCORD else log.info)(event_msg)
    return jsonify(ok=True)


@app.route('/ratings/<president>', methods=['GET'])
def ratings(president):
    """Aggregate (avg, count, sum) per bar for one president.

    Returns {"<bar_id>": {"avg": 7.4, "count": 12, "sum": 88}, ...},
    including only bars whose non-quarantined vote count is >=
    RATING_MIN_DISPLAY (default 1, i.e. every bar with votes). A missing
    key means "no votes yet" — the others' ratings view renders those
    as empty rails.

    `sum` is the exact integer total of all (non-quarantined) ratings so
    the client can do lossless optimistic-update math (sum±vote, then
    divide by count) instead of reconstructing the running total from
    the already-rounded `avg` and drifting on every vote.

    GET, so no Origin/honeypot/rate-limit gates — it's a read of public
    aggregate data and Apache can cache it freely if needed later.
    """
    if not _PRESIDENT_RE.match(president or ''):
        abort(400)

    with db() as conn:
        rows = conn.execute(
            'SELECT bar_id, AVG(rating) AS avg, COUNT(*) AS n, '
            'SUM(rating) AS total '
            'FROM ratings WHERE president=? AND quarantined=0 '
            'GROUP BY bar_id HAVING n >= ?',
            (president, RATING_MIN_DISPLAY),
        ).fetchall()

    # Round avg to one decimal place — matches what the UI displays.
    # Doing it server-side keeps client math trivial and means the wire
    # format is the displayed format. `sum` stays unrounded so optimistic
    # updates can recompute a fresh avg from an exact running total.
    out = {
        r['bar_id']: {'avg': round(r['avg'], 1), 'count': r['n'], 'sum': r['total']}
        for r in rows
    }
    return jsonify(out)


def _quiz_request(route):
    """The gates both quiz routes share, in the order /rate keeps them:
    origin, then the rate limit, then the body. Returns (req, None) with
    the checked fields, or (None, response) to send back as it is."""
    origin = request.headers.get('Origin', '')
    if origin not in ALLOWED_ORIGINS:
        probe_ip = get_client_ip()
        log.info('%s: rejected bad origin %r ip=%r', route, origin, probe_ip)
        if note_origin_rejection(probe_ip):
            notify.warning(
                'probe alert: %d+ origin rejections from %s in last hour '
                '(latest origin=%r)',
                ORIGIN_REJECT_THRESHOLD, probe_ip, origin[:120],
            )
        abort(403)

    ip_hash = hash_ip(get_client_ip())
    ok, reason = quiz_rate_limit_check(ip_hash)
    if not ok:
        log.info('%s: rate limited (%s) ip=%s', route, reason, ip_hash[:8])
        if reason == 'global':
            notify.warning(
                'quiz global rate limit tripped (cap=%d/%ds)',
                QUIZ_GLOBAL_MAX, QUIZ_GLOBAL_WINDOW_SEC,
            )
        return None, (jsonify(ok=False, error='too many requests — try again later'), 429)

    data = json_body()
    slug = clean_input(data.get('quiz'))
    quiz = QUIZZES.get(slug)
    if quiz is None:
        return None, (jsonify(ok=False, error='unknown quiz'), 400)
    run = clean_input(data.get('run'))
    if not _QUIZ_RUN_RE.match(run):
        return None, (jsonify(ok=False, error='invalid run'), 400)
    # Context, not an answer: a key that is not a date is dropped rather
    # than refused, the way /hire-me treats an unknown lens.
    key = clean_input(data.get('v'))
    if not _QUIZ_KEY_RE.match(key):
        key = None
    # Like the key, a ticket is never refused: a run without a good one is
    # answered as any other, and the review decides what it is worth.
    ticket, started_at = _quiz_ticket_check(slug, run, data.get('t'))

    return {'slug': slug, 'quiz': quiz, 'run': run, 'key': key,
            'ticket': ticket, 'started_at': started_at,
            'ip_hash': ip_hash, 'data': data}, None


def _quiz_ticket_sign(slug, run, issued_ms):
    msg = f'{slug}|{run}|{issued_ms}'.encode('utf-8')
    return hmac.new(_QUIZ_TICKET_KEY, msg, hashlib.sha256).hexdigest()[:32]


def _quiz_ticket_make(slug, run):
    issued_ms = int(time.time() * 1000)
    return f'{issued_ms}.{_quiz_ticket_sign(slug, run, issued_ms)}'


def _quiz_ticket_check(slug, run, t):
    """('ok', when it was given as UTC ISO), ('none', None) when the page
    sent no ticket, or ('bad', None) for one this service never gave this
    run: a wrong signature, or a time more than a minute ahead of now."""
    t = clean_input(t)
    if not t:
        return 'none', None
    m = _QUIZ_TICKET_RE.match(t)
    if not m:
        return 'bad', None
    issued_ms = int(m.group(1))
    if not hmac.compare_digest(m.group(2), _quiz_ticket_sign(slug, run, issued_ms)):
        return 'bad', None
    if issued_ms > (time.time() + 60) * 1000:
        return 'bad', None
    when = datetime.datetime.fromtimestamp(issued_ms / 1000, datetime.timezone.utc)
    return 'ok', when.isoformat()


def _quiz_counts(rows, keys):
    # Only what the quiz still offers is counted, so a row left under an
    # id the page no longer has can't add to the total without a bar.
    counts = {k: 0 for k in keys}
    for r in rows:
        if r['k'] in counts:
            counts[r['k']] = r['n']
    return counts, sum(counts.values())


def _click_offset(v):
    """A press offset as quiz.js sends it, or None: a finite number of CSS
    pixels, rounded to a tenth. Anything else (a key, an old page, junk)
    is stored as NULL rather than refused, the way a bad key date is."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    if not math.isfinite(v) or abs(v) > 4000:
        return None
    return round(float(v), 1)


def _click_share(v):
    """A press as a share of the answer's width or height, or None: 0 at
    one edge, 1 at the other, rounded to a thousandth. A press is inside
    the answer it lands on, so anything far outside that is junk."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    if not math.isfinite(v) or not -0.05 <= v <= 1.05:
        return None
    return round(float(v), 3)


def _click_trusted(v):
    """1 if quiz.js says a person made the pick, 0 if a script did, None
    if it said nothing (a page from before 2026-12-16, or junk)."""
    if v in (0, 1) and not isinstance(v, float):
        return int(v)
    return None


def _quiz_judge(conn, slug, run, finished):
    """What the review hook says of this run's answers so far: (reason,
    note), or (None, None) for a run it passes or when there is no hook."""
    if _quiz_review is None:
        return None, None
    rows = [dict(r) for r in conn.execute(
        'SELECT received_at, question, choice, click_dx, click_dy, click_fx, click_fy, '
        'click_trusted, ticket, started_at FROM quiz_answers '
        'WHERE quiz=? AND run=? ORDER BY received_at, id',
        (slug, run),
    )]
    try:
        try:
            verdict = _quiz_review.judge(rows, finished, quiz=slug)
        except TypeError:
            # A quiz_review.py from before 2026-12-14 judges every
            # quiz alike and takes no quiz.
            verdict = _quiz_review.judge(rows, finished)
    except Exception as exc:  # the hook must never cost a reader the quiz
        log.warning('quiz review failed for run %s: %r', run[:8], exc)
        return None, None
    if not verdict:
        return None, None
    note = getattr(verdict, 'note', None)
    return str(verdict)[:40], (str(note)[:300] if note else None)


def _quiz_set_aside(conn, slug, run, finished):
    """(reason, note) if this run is set aside, else (None, None). A run set
    aside stays set aside; otherwise the review hook, if there is one,
    judges its answers so far, and a reason from it marks every row of the
    run, in both tables, including any added since. The note says what the
    review saw (how fast, how many answers, which rule), and the moment a
    run is first set aside it goes to the journal with the reason. Called
    after each new row, inside the same connection, so the mark lands
    before the counts are read.

    A run set aside as 'paused' (the review's pause switch) is judged again
    on every new row all the same, and its note kept up to date, so what
    the rules would have said of it is there when the pause comes off."""
    row = conn.execute(
        'SELECT quarantine_reason, quarantine_note FROM quiz_answers '
        'WHERE quiz=? AND run=? AND quarantined=1 '
        'UNION ALL '
        'SELECT quarantine_reason, quarantine_note FROM quiz_results '
        'WHERE quiz=? AND run=? AND quarantined=1 '
        'LIMIT 1',
        (slug, run, slug, run),
    ).fetchone()
    if row:
        reason, note = (row['quarantine_reason'] or 'set aside'), row['quarantine_note']
        if reason == 'paused':
            again, again_note = _quiz_judge(conn, slug, run, finished)
            if again == 'paused' and again_note and again_note != note:
                note = again_note
                for table in ('quiz_answers', 'quiz_results'):
                    conn.execute(
                        f'UPDATE {table} SET quarantine_note=? WHERE quiz=? AND run=?',
                        (note, slug, run),
                    )
        # Rows added since the run was set aside are marked like the rest.
        for table in ('quiz_answers', 'quiz_results'):
            conn.execute(
                f'UPDATE {table} SET quarantined=1, quarantine_reason=?, quarantine_note=? '
                'WHERE quiz=? AND run=? AND quarantined=0',
                (reason, note, slug, run),
            )
        return reason, note

    reason, note = _quiz_judge(conn, slug, run, finished)
    if reason:
        for table in ('quiz_answers', 'quiz_results'):
            conn.execute(
                f'UPDATE {table} SET quarantined=1, quarantine_reason=?, quarantine_note=? '
                'WHERE quiz=? AND run=? AND quarantined=0',
                (reason, note, slug, run),
            )
        log.info('quiz run %s on %s set aside: %s%s', run[:8], slug, reason,
                 f' ({note})' if note else '')
    return reason, note


@app.route('/suggest/quiz/start', methods=['POST'])
def quiz_start():
    """A ticket for one go at a quiz, asked for when the reader presses
    Start (or Take it again).

    Body: {"quiz": "<slug>", "run": "<hex>"}

    Returns {"ok": true, "t": "<ticket>"}. The page sends the ticket back
    with each answer and the result, so the review can tell a run that
    began on the page from answers sent with no page at all, and how long
    after Start its first answer came. Nothing is stored here.
    """
    req, err = _quiz_request('quiz/start')
    if err:
        return err
    log.info('quiz start: %s run=%s ip=%s', req['slug'], req['run'][:8], req['ip_hash'][:8])
    return jsonify(ok=True, t=_quiz_ticket_make(req['slug'], req['run']))


@app.route('/suggest/quiz/answer', methods=['POST'])
def quiz_answer():
    """Count one answer and say how every reader has answered.

    Body: {"quiz": "<slug>", "run": "<hex>", "q": "<question id>",
           "choice": "yes"|"unsure"|"no", "v": "<YYYY-MM-DD>",
           "t": "<ticket>", "dx": <px>, "dy": <px>,
           "fx": <0-1>, "fy": <0-1>, "tr": 1|0}

    Everything after v is optional (see quiz.js): the run's ticket, where
    the pick was pressed in pixels from the answer's middle and as shares
    of its size, and whether a person made it.

    Returns {"ok": true, "total": n} and, once n reaches QUIZ_MIN_DISPLAY,
    "counts": {"yes": a, "unsure": b, "no": c}. The reader's own answer is
    in the numbers. A run that has already answered the question gets the
    numbers and changes nothing: its first answer is the one that counts.
    A run set aside (_quiz_set_aside) gets the same reply, its own answer
    added to numbers that leave every run set aside out.
    """
    req, err = _quiz_request('quiz/answer')
    if err:
        return err

    q = clean_input(req['data'].get('q'))
    choice = clean_input(req['data'].get('choice'))
    if q not in req['quiz']['questions']:
        return jsonify(ok=False, error='unknown question'), 400
    if choice not in QUIZ_CHOICES:
        return jsonify(ok=False, error='choice must be yes, unsure or no'), 400

    dx = _click_offset(req['data'].get('dx'))
    dy = _click_offset(req['data'].get('dy'))
    if dx is None or dy is None:
        dx = dy = None
    fx = _click_share(req['data'].get('fx'))
    fy = _click_share(req['data'].get('fy'))
    if fx is None or fy is None:
        fx = fy = None
    trusted = _click_trusted(req['data'].get('tr'))

    with db() as conn:
        cur = conn.execute(
            'INSERT OR IGNORE INTO quiz_answers '
            '(received_at, quiz, key_version, run, question, choice, ip_hash, click_dx, click_dy, '
            'click_fx, click_fy, click_trusted, ticket, started_at) '
            'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            (now_utc_iso(), req['slug'], req['key'], req['run'], q, choice, req['ip_hash'], dx, dy,
             fx, fy, trusted, req['ticket'], req['started_at']),
        )
        aside, _note = _quiz_set_aside(conn, req['slug'], req['run'], finished=False)
        rows = conn.execute(
            'SELECT choice AS k, COUNT(*) AS n FROM quiz_answers '
            'WHERE quiz=? AND question=? AND quarantined=0 GROUP BY choice',
            (req['slug'], q),
        ).fetchall()
        # The run's own first answer, which is the one it sees itself in.
        own = conn.execute(
            'SELECT choice FROM quiz_answers WHERE quiz=? AND run=? AND question=?',
            (req['slug'], req['run'], q),
        ).fetchone()

    counts, total = _quiz_counts(rows, QUIZ_CHOICES)
    if aside and own and own['choice'] in counts:
        counts[own['choice']] += 1
        total += 1
    log.info('quiz answer: %s/%s %s (%s) ip=%s%s', req['slug'], q, choice,
             'new' if cur.rowcount else 'repeat', req['ip_hash'][:8],
             f' set aside: {aside}' if aside else '')
    if total < QUIZ_MIN_DISPLAY:
        return jsonify(ok=True, total=total)
    return jsonify(ok=True, total=total, counts=counts)


@app.route('/suggest/quiz/result', methods=['POST'])
def quiz_result():
    """Count the reader type a finished run came to, and say how every
    finished run has come out.

    Body: {"quiz": "<slug>", "run": "<hex>", "label": "<type>", "v": ...,
           "t": "<ticket>"}

    The type is worked out on the page and taken as sent. It is checked
    against the quiz's own list, so the worst a forged one can do is add
    one to a real type, which is no more than taking the quiz again does.
    Same reply shape as /suggest/quiz/answer, counts keyed by type, and
    the same for a run set aside: its own type added, everyone set aside
    left out.
    """
    req, err = _quiz_request('quiz/result')
    if err:
        return err

    label = clean_input(req['data'].get('label'))
    if label not in req['quiz']['types']:
        return jsonify(ok=False, error='unknown reader type'), 400

    with db() as conn:
        cur = conn.execute(
            'INSERT OR IGNORE INTO quiz_results '
            '(received_at, quiz, key_version, run, label, ip_hash, ticket, started_at) '
            'VALUES (?,?,?,?,?,?,?,?)',
            (now_utc_iso(), req['slug'], req['key'], req['run'], label, req['ip_hash'],
             req['ticket'], req['started_at']),
        )
        aside, note = _quiz_set_aside(conn, req['slug'], req['run'], finished=True)
        rows = conn.execute(
            'SELECT label AS k, COUNT(*) AS n FROM quiz_results '
            'WHERE quiz=? AND quarantined=0 GROUP BY label',
            (req['slug'],),
        ).fetchall()
        own = conn.execute(
            'SELECT label FROM quiz_results WHERE quiz=? AND run=?',
            (req['slug'], req['run']),
        ).fetchone()

    counts, total = _quiz_counts(rows, req['quiz']['types'])
    if aside and own and own['label'] in counts:
        counts[own['label']] += 1
        total += 1
    if cur.rowcount:
        msg = 'quiz: %s finished as %s (ip=%s)' % (req['slug'], label, req['ip_hash'][:8])
        if aside:
            msg += ', set aside: %s' % aside
            if note:
                msg += ' (%s)' % note
        channel = quiz_notify_for.get(req['slug'], quiz_notify)
        (channel.info if QUIZ_LOG_TO_DISCORD else log.info)(msg)
    # ARTIFICIAL: result_seed made-up results per type (quizzes.py), added to
    # the reply only, never stored. With a seed there is no 100%-of-one-reader
    # to hide, so the share is sent from the first result on.
    seed = req['quiz'].get('result_seed', 0)
    if seed:
        counts = {k: n + seed for k, n in counts.items()}
        total += seed * len(counts)
    elif total < QUIZ_MIN_DISPLAY:
        return jsonify(ok=True, total=total)
    return jsonify(ok=True, total=total, counts=counts)


@app.route('/suggest/quiz/poll', methods=['POST'])
def quiz_poll():
    """Keep the exit poll of a finished run.

    Body: {"quiz": "<slug>", "run": "<hex>", "v": ..., "t": ...,
           "a": {"<question>": "<answer>", ...},
           "o": {"<question>": "<typed under Other>", ...},
           "website": ""}

    A question left out of "a" was skipped. Every answer is one of a closed
    set (poll in quizzes.py); "o" is the one place a reader's own words
    come in, and _POLL_TEXT_RE is all they may be. One bad value refuses the
    whole poll.

    Only a run with a result can have a poll, and only one: sent again, it
    gets the same reply and changes nothing. Returns {"ok": true}; what
    readers answer is never sent back to a page.
    """
    req, err = _quiz_request('quiz/poll')
    if err:
        return err
    slug, run, data = req['slug'], req['run'], req['data']
    poll = req['quiz'].get('poll')
    if not poll:
        return jsonify(ok=False, error='this quiz has no poll'), 400

    # Honeypot: same bargain as /suggest; see the note there.
    if honeypot_filled(data):
        log.info('honeypot hit (quiz poll) ip=%s', req['ip_hash'][:8])
        return jsonify(ok=True)

    picks, typed = data.get('a'), data.get('o') or {}
    if not isinstance(picks, dict) or not isinstance(typed, dict):
        return jsonify(ok=False, error='invalid poll'), 400

    # The typed text first, before anything is refused for a plainer
    # reason, so an attempt with other things wrong in it is still seen.
    for q, text in typed.items():
        if not isinstance(text, str) or not _POLL_TEXT_RE.fullmatch(text):
            note_poll_tripwire(slug, q, text)
            return jsonify(ok=False, error='invalid text'), 400
    for q, choice in picks.items():
        if q not in poll or choice not in poll[q]['choices']:
            return jsonify(ok=False, error='unknown answer'), 400
    for q in typed:
        if q not in poll or not poll[q]['text'] or picks.get(q) != 'other':
            return jsonify(ok=False, error='text without Other'), 400
    if not picks:
        return jsonify(ok=False, error='nothing answered'), 400

    with db() as conn:
        if not conn.execute('SELECT 1 FROM quiz_results WHERE quiz=? AND run=?',
                            (slug, run)).fetchone():
            return jsonify(ok=False, error='finish the quiz first'), 409
        new = not conn.execute('SELECT 1 FROM quiz_polls WHERE quiz=? AND run=?',
                               (slug, run)).fetchone()
        if new:
            now = now_utc_iso()
            conn.executemany(
                'INSERT OR IGNORE INTO quiz_polls '
                '(received_at, quiz, run, question, choice, other_text) VALUES (?,?,?,?,?,?)',
                [(now, slug, run, q, picks[q], (typed.get(q) or '').strip() or None)
                 for q in poll if q in picks],
            )
    log.info('quiz poll: %s run=%s %d answered (%s) ip=%s', slug, run[:8], len(picks),
             'new' if new else 'repeat', req['ip_hash'][:8])
    return jsonify(ok=True)


def post_to_discord(sid, president, event, source, why):
    # Truncate first, then escape — escaping last guarantees we don't slice
    # through a backslash sequence and produce a malformed value.
    fields = [
        {'name': 'President', 'value': escape_discord_md(president[:1024]), 'inline': True},
        {'name': 'Event', 'value': escape_discord_md(event[:1024]), 'inline': False},
    ]
    if source:
        fields.append({'name': 'Source', 'value': escape_discord_md(source[:1024]), 'inline': False})
    if why:
        fields.append({'name': 'Why it matters', 'value': escape_discord_md(why[:1024]), 'inline': False})

    payload = {
        'username': 'Paul Revere',
        'embeds': [
            {
                'title': f'New Suggestion #{sid}',
                'color': 0xB89A5E,
                'fields': fields,
                'timestamp': now_utc_iso(),
            }
        ],
    }
    r = requests.post(WEBHOOK_URL, json=payload, timeout=5)
    r.raise_for_status()


def post_case_to_discord(sid, case_name, kind, detail, source, alias=''):
    """Corrections embed for a Case Chronicle page. Same truncate-then-escape
    order as post_to_discord, for the same reason.

    case_name comes from CHRONICLE_CASES, never from the request, so the
    title is not a place the caller can write."""
    fields = [
        {'name': 'What', 'value': escape_discord_md(kind[:1024]), 'inline': True},
        {'name': 'Detail', 'value': escape_discord_md(detail[:1024]), 'inline': False},
    ]
    if source:
        fields.append({'name': 'Source', 'value': escape_discord_md(source[:1024]), 'inline': False})
    if alias:
        fields.append({'name': 'Credit as', 'value': escape_discord_md(alias[:1024]), 'inline': True})

    payload = {
        'username': 'Court Reporter',
        'embeds': [
            {
                'title': f'{case_name} — correction #{sid}',
                'color': 0x6F4A2E,
                'fields': fields,
                'timestamp': now_utc_iso(),
            }
        ],
    }
    r = requests.post(CASE_WEBHOOK_URL, json=payload, timeout=5)
    r.raise_for_status()


def post_hire_me_to_discord(sid, best, role, reader, note, lens):
    """Answers embed for /hire-me/. The three answers are printed from this
    file's own tables, never from the request; only the note is the
    reader's text, and it is truncated and then escaped like the rest."""
    fields = []
    if best:
        fields.append({'name': 'Best project', 'value': HIRE_ME_BEST[best], 'inline': True})
    if role:
        fields.append({'name': 'Would hire for', 'value': HIRE_ME_ROLE[role], 'inline': True})
    if reader:
        fields.append({'name': 'Reader', 'value': HIRE_ME_READER[reader], 'inline': True})
    if note:
        fields.append({'name': 'Note', 'value': escape_discord_md(note[:1024]), 'inline': False})
    if lens:
        fields.append({'name': 'Lens at the time', 'value': lens, 'inline': True})

    payload = {
        'username': 'Front Desk',
        'embeds': [
            {
                'title': f'Hire Me, answers #{sid}',
                'color': 0x8F4C1E,
                'fields': fields,
                'timestamp': now_utc_iso(),
            }
        ],
    }
    r = requests.post(HIRE_ME_WEBHOOK_URL, json=payload, timeout=5)
    r.raise_for_status()


if __name__ == '__main__':
    app.run(host=LISTEN_HOST, port=LISTEN_PORT)
