"""Finding a suggestion's text on a live page, and drawing it on.

A suggestion names the words it is about exactly as a reader sees them. This
module reads a page's HTML as its visible text, finds those words, and puts a
numbered <mark> round them in the source, widened to whole elements where a
phrase starts or ends inside a link, so the tags still nest.

Nothing here writes a file. review.py reads the page from the site folder each
time it changes, so the highlights are always on the page as it is today.
"""

import difflib
import html
import re

VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
        'meta', 'param', 'source', 'track', 'wbr'}
RAW = {'script', 'style'}
TOKEN = re.compile(
    r'<!--.*?-->|<![^>]*>'
    r'|<(/?)([a-zA-Z][\w:-]*)((?:[^>"\']|"[^"]*"|\'[^\']*\')*)>', re.S)
ATTR = re.compile(r'([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+)))?')
ENTITY = re.compile(r'&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);')
SPACE = set(' \t\n\r\f\v\u00a0\u2009\u202f')


# ── A page as its visible text ────────────────────────────────────────────

class El:
    """One element: where its tag starts and ends in the source (os, oe),
    where its closing tag does (cs, ce), and what it sits in."""

    def __init__(self, tag, attrs, os_, oe, parent):
        self.tag, self.attrs, self.os, self.oe = tag, attrs, os_, oe
        self.cs = self.ce = None
        self.parent = parent
        self.classes = set(attrs.get('class', '').split())
        # the wash of exhibits behind a page is decoration, not its text
        self.skip = 'exhibits' in self.classes or (parent is not None and parent.skip)

    def chain(self):
        out, el = [], self
        while el is not None:
            out.append(el)
            el = el.parent
        return out[::-1]


def parse(src):
    """The visible text of <body> as (character, start, end, element), runs
    of white space collapsed to one space, and every element."""
    root = El('#root', {}, 0, 0, None)
    root.cs = root.ce = len(src)
    stack, els, chars = [root], [], []
    in_body = False
    pos = 0
    lower = src.lower()

    def put(ch, s, e, el):
        if ch in SPACE:
            if chars and chars[-1][0] == ' ':
                return
            ch = ' '
        chars.append((ch, s, e, el))

    def text(a, b):
        if not in_body or stack[-1].skip:
            return
        el, seg, i = stack[-1], src[a:b], 0
        for m in ENTITY.finditer(seg):
            for k in range(i, m.start()):
                put(seg[k], a + k, a + k + 1, el)
            for ch in html.unescape(m.group(0)):
                put(ch, a + m.start(), a + m.end(), el)
            i = m.end()
        for k in range(i, len(seg)):
            put(seg[k], a + k, a + k + 1, el)

    while True:
        m = TOKEN.search(src, pos)
        if not m:
            text(pos, len(src))
            break
        text(pos, m.start())
        pos = m.end()
        if m.group(2) is None:          # a comment, or the doctype
            continue
        tag = m.group(2).lower()
        if m.group(1) == '/':
            for k in range(len(stack) - 1, 0, -1):
                if stack[k].tag == tag:
                    for el in stack[k + 1:]:
                        el.cs = el.ce = m.start()
                    stack[k].cs, stack[k].ce = m.start(), m.end()
                    del stack[k:]
                    break
            continue
        attrs = {}
        for a in ATTR.finditer(m.group(3)):
            val = next((v for v in a.group(2, 3, 4) if v is not None), '')
            attrs[a.group(1).lower()] = html.unescape(val)
        el = El(tag, attrs, m.start(), m.end(), stack[-1])
        els.append(el)
        if tag == 'body':
            in_body = True
        if tag in RAW:
            end = lower.find(f'</{tag}', m.end())
            if end < 0:                 # never closed, so the rest of the page is inside it
                el.cs = el.ce = pos = len(src)
                continue
            el.cs, el.ce = end, src.find('>', end) + 1 or len(src)
            pos = el.ce
        elif tag in VOID or m.group(3).rstrip().endswith('/'):
            el.cs = el.ce = m.end()
        else:
            stack.append(el)
    for el in stack[1:]:
        el.cs = el.ce = len(src)
    return chars, els


def _norm(ch):
    if ch in '\u2019\u2018\u02bc':
        return "'"
    if ch in '\u201c\u201d':
        return '"'
    return ch


def needle(s):
    """Text as it is looked for: straight quotes, single spaces."""
    s = ''.join(' ' if c in SPACE else _norm(c) for c in s)
    return re.sub(' +', ' ', s).strip()


class Page:
    def __init__(self, src):
        self.src = src
        self.chars, self.els = parse(src)
        self.hay = ''.join(_norm(c[0]) for c in self.chars)
        self.ids = {el.attrs['id']: el for el in self.els if 'id' in el.attrs}

    def find(self, text, inside=None, mark=None):
        """Every (first, last) stretch of visible text that reads `text`;
        `inside` keeps to the element with that id, and `mark` narrows each
        one to part of itself."""
        pat = needle(text)
        hits, start = [], 0
        while pat:
            i = self.hay.find(pat, start)
            if i < 0:
                break
            hits.append((i, i + len(pat)))
            start = i + 1
        if inside:
            box = self.ids.get(inside)
            hits = [(i, j) for i, j in hits
                    if box and self.chars[i][1] >= box.os and self.chars[j - 1][2] <= box.ce]
        if mark:
            sub = needle(mark)
            at = [(i, self.hay[i:j].find(sub)) for i, j in hits]
            hits = [(i + k, i + k + len(sub)) for i, k in at if k >= 0]
        return hits

    def find_attr(self, attr, text):
        want = needle(text)
        return [el for el in self.els if needle(el.attrs.get(attr, '')) == want]

    def span(self, i, j):
        """Where a mark round visible [i, j) goes in the source."""
        s, e = self.chars[i][1], self.chars[j - 1][2]
        a, b = self.chars[i][3].chain(), self.chars[j - 1][3].chain()
        k = 0
        while k < len(a) and k < len(b) and a[k] is b[k]:
            k += 1
        if len(a) > k:
            s = a[k].os
        if len(b) > k:
            e = b[k].ce
        return s, e

    def text(self, i, j):
        return ''.join(c[0] for c in self.chars[i:j]).strip()


def draw(src, wraps, decided=None):
    """The page with its marks in. Each wrap is (start, end, n, level, kind),
    most wanted first: one that overlaps a wrap already taken is left to the
    list. The first mark of a suggestion carries the id a link jumps to.
    `decided` says which are approved or passed, and is only for how they
    look: {n: 'approved'}."""
    taken = []
    for w in wraps:
        if all(w[1] <= t[0] or t[1] <= w[0] for t in taken):
            taken.append(w)
    seen, out, last = set(), [], 0
    for s, e, n, level, kind in sorted(taken):
        ident = '' if n in seen else f' id="rv-{n}"'
        seen.add(n)
        tag, cls = ('span', f'rv rv-{level} rv-box') if kind == 'box' else ('mark', f'rv rv-{level}')
        if n in (decided or {}):
            cls += f' is-{decided[n]}'
        out += [src[last:s], f'<{tag} class="{cls}" data-rv="{n}"{ident}>', src[s:e], f'</{tag}>']
        last = e
    out.append(src[last:])
    return ''.join(out)


# ── Where a suggestion sits, said for whoever is reading the review ───────

def place_of(chain):
    flat = set().union(*(el.classes for el in chain))
    if 'gloss' in flat:
        return 'In the glossary, behind the Terms button'
    if 'fix' in flat:
        return 'In the corrections form, at the foot of the page'
    if 'band-notes' in flat:
        return 'In the Notes at the foot of the page'
    if 'drawer-chain' in flat:
        return 'Inside the “Logic chain” drawer'
    if 'drawer' in flat:
        return 'Inside the “Detail” drawer'
    if 'party-x' in flat:
        return 'Behind the party card’s More button'
    if 'tl-x' in flat:
        return 'Behind the card’s More button'
    if 'cf-x' in flat:
        return 'Behind the card’s + button'
    if 'cr-cast' in flat:
        return 'In the list beside the plan, when that person or part of the room is in view'
    if 'cr-days' in flat:
        return 'In “Days in court”, shown in the moment panel'
    if 'h4' in {el.tag for el in chain} and 'dp-block' in flat:
        return 'Inside the “Detail” drawer'
    return 'Showing when the page loads'


# ── What changes, word by word ────────────────────────────────────────────

WORDS = re.compile(r'\s+|[\w’\'§.-]+|[^\w\s]')


def diff(a, b):
    """Two texts as HTML, the words that go struck out in the first and the
    words that come underlined in the second. review.js does the same for
    wording typed on the page, so the two are to be kept in step."""
    ta, tb = WORDS.findall(a), WORDS.findall(b)
    merged = []
    for op in difflib.SequenceMatcher(None, ta, tb, autojunk=False).get_opcodes():
        # a run of plain space between two changes belongs to the change,
        # or every space in a rewritten sentence shows as kept
        gap = op[0] == 'equal' and all(t.isspace() for t in ta[op[1]:op[2]])
        if merged and merged[-1][0] != 'equal' and (gap or op[0] != 'equal'):
            merged[-1] = ('replace', merged[-1][1], op[2], merged[-1][3], op[4])
        else:
            merged.append(op)
    left, right = [], []
    for tag, i1, i2, j1, j2 in merged:
        x = html.escape(''.join(ta[i1:i2]), quote=False)
        y = html.escape(''.join(tb[j1:j2]), quote=False)
        if tag == 'equal':
            left.append(x)
            right.append(y)
        else:
            left.append(f'<del>{x}</del>' if x else '')
            right.append(f'<ins>{y}</ins>' if y else '')
    return ''.join(left), ''.join(right)


def smart(s):
    """Straight quotes made curly."""
    if not s:
        return s
    s = re.sub(r'(^|[\s(\[\n])"', '\\1“', s)
    s = s.replace('"', '”')
    s = re.sub(r"(^|[\s(\[\n])'(?=\w)", '\\1‘', s)
    return s.replace("'", '’')
