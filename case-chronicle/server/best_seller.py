#!/usr/bin/env python3
"""
Which case stands face out on the Case Chronicle's front page as its Best
Seller: the one with the most visits over the last four weeks.

It counts Apache's own access log, so nothing is added to any page and
nothing new is kept about anybody. A visit is one reader (an address and a
browser) opening any page of a case, its quiz included, counted once a day
however many pages they open. Crawlers, scripts, link previews and the
site's own network are left out.

What it writes is case-chronicle/best-seller.json, which says which case
and nothing more: no counts, because anyone can read that file. The front
page's script reads it (chronicle.js, "the best seller").

    sudo python3 best_seller.py            # count, and write the file
    sudo python3 best_seller.py --show     # print the counts, write nothing

    --days 28      how far back to count (Apache keeps about four weeks)
    --logs GLOB    default /var/log/httpd/access_log* (.gz is read too)
    --out PATH     where to write, default as above

The log is readable by root only. best-seller.timer runs this once a day;
DEPLOYMENT.md has how to set it up, and how to pick the case by hand.
"""

import argparse
import datetime
import functools
import glob
import gzip
import ipaddress
import json
import re
import sys
from collections import Counter
from pathlib import Path

CHRONICLE = Path(__file__).resolve().parents[1]
LOGS = '/var/log/httpd/access_log*'

LINE = re.compile(r'(\S+) \S+ \S+ \[([^\]]+)\] "GET (/case-chronicle/[^ "]*) [^"]*" (?:200|304) \S+'
                  r'(?: "(?:[^"\\]|\\.)*" "((?:[^"\\]|\\.)*)")?')
# Cubot makes phones.
NOT_A_READER = re.compile(r'(?<!cu)bot|crawl|spider|slurp|preview|fetch|scan|monitor|headless|lighthouse|facebookexternalhit|embed|'
                          r'curl|wget|python|httpx|aiohttp|axios|okhttp|go-http|java/|libwww|scrapy|node|ruby|perl', re.I)
# The house, the server itself, and Tailscale's own range.
OURS = [ipaddress.ip_network(n) for n in ('127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16',
                                          '100.64.0.0/10', '::1/128', 'fc00::/7', 'fe80::/10')]


def on_the_shelf():
    """The cases with a volume on the front page that opens: the only ones
    the page could show."""
    hub = (CHRONICLE / 'index.html').read_text(encoding='utf-8')
    return set(re.findall(r'<a class="bk [^"]*" href="/case-chronicle/([a-z0-9-]+)/"', hub))


@functools.lru_cache(maxsize=None)
def ours(address):
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    ip = getattr(ip, 'ipv4_mapped', None) or ip      # ::ffff:192.168.1.5
    return any(ip in net for net in OURS)


@functools.lru_cache(maxsize=None)
def date(said):
    """26/Dec/2026, as the log writes it. None if it isn't one."""
    try:
        return datetime.datetime.strptime(said, '%d/%b/%Y').date()
    except ValueError:
        return None


def lines(pattern):
    for path in glob.glob(pattern):
        opener = gzip.open if path.endswith('.gz') else open
        with opener(path, 'rt', encoding='utf-8', errors='replace') as log:
            yield from log


def visits(log, cases, first):
    """Counter of case -> visits, from the day first on. A page is an
    address ending in a slash or in index.html; everything else a page
    loads is not a visit."""
    seen = set()
    for line in log:
        m = LINE.match(line)
        if not m:
            continue
        address, when, path, browser = m.groups()
        case, _, rest = path.split('?')[0].removeprefix('/case-chronicle/').partition('/')
        if case not in cases or not (rest == '' or rest.endswith('/') or rest.endswith('index.html')):
            continue
        if not browser or browser == '-' or NOT_A_READER.search(browser) or ours(address):
            continue
        day = date(when.partition(':')[0])
        if day and day >= first:
            seen.add((case, day, address, browser))
    return Counter(case for case, *_ in seen)


def current(out):
    try:
        return json.loads(out.read_text(encoding='utf-8')).get('case')
    except (OSError, ValueError, AttributeError):
        return None


def pick(counts, now):
    """The most visited. A tie stays with the one already standing there."""
    top = max(counts.values())
    level = sorted(case for case, n in counts.items() if n == top)
    return now if now in level else level[0]


def write(out, case):
    """Whole or not at all: a reader never gets half a file."""
    new = out.with_name(out.name + '.new')
    new.write_text(json.dumps({'case': case, 'as_of': datetime.date.today().isoformat()}) + '\n', encoding='utf-8')
    new.chmod(0o644)
    new.replace(out)


def main():
    ap = argparse.ArgumentParser(description='Pick the Case Chronicle\'s Best Seller from Apache\'s log.')
    ap.add_argument('--days', type=int, default=28)
    ap.add_argument('--logs', default=LOGS)
    ap.add_argument('--out', type=Path, default=CHRONICLE / 'best-seller.json')
    ap.add_argument('--show', action='store_true', help='print the counts and write nothing')
    args = ap.parse_args()

    first = datetime.date.today() - datetime.timedelta(days=args.days - 1)      # today is one of them
    counts = visits(lines(args.logs), on_the_shelf(), first)
    if not counts:
        sys.exit(f'No visits found in {args.logs}. Nothing written. (The log needs root to read.)')

    now = current(args.out)
    best = pick(counts, now)
    if args.show:
        print(f'Visits in the last {args.days} days')
        for case, n in counts.most_common():
            print(f'{n:7,}  {case}{"   <- Best Seller" if case == best else ""}')
        return
    write(args.out, best)
    print(f'Best Seller: {best}' + ('' if best == now else f' (was {now or "not set"})'))


if __name__ == '__main__':
    main()
