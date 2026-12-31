/* ═══════════════════════════════════════════════
   my-kings-cadence.js — /my-kings-cadence
   frontendneeded.com

   Four views over ESPN's public NFL endpoints:

     week       this week's slate, grouped by local day
     teams      one team's season, bye week included
     standings  AFC / NFC, by division
     playoffs   the bracket, and each team's way into it
                (drawn by playoffs.js, counted by playoff-odds.js)

   Everything runs in the browser. The endpoints below are
   open, keyless and send Access-Control-Allow-Origin: *,
   so the page needs no server of its own and no secret to
   keep — which is what makes it free to run.

   Two things worth knowing about the data:

   1. The scoreboard response carries the league calendar,
      and the calendar is the only honest answer to "what
      week is it". Week 1 of 2026 runs until Sep 16 07:00Z,
      so a Tuesday visitor is still owed last night's game,
      not Thursday's. Guessing from the date would get that
      wrong for two days out of every seven.

   2. A competitor's record is the record as it stands now,
      on both played and unplayed games — so a Week 12 card
      shows what each team has done to date. That is what
      you want on a schedule page, and it is why the record
      is rendered small: it is context, not the subject.
   ═══════════════════════════════════════════════ */

(function () {
    'use strict';

    /* ═══════════════════════════════════════════════
       ENDPOINTS
       ═══════════════════════════════════════════════ */

    var SITE = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
    var WEB = 'https://site.web.api.espn.com/apis/v2/sports/football/nfl';
    var POWER = 'https://site.web.api.espn.com/apis/fitt/v3/sports/football/nfl/powerindex';

    /* Cache lifetimes. The scoreboard is short because scores move;
       everything else is measured in minutes because it does not. A
       live game shortens the scoreboard's life further (see poll()). */
    var TTL = {
        scoreboard: 60 * 1000,
        standings: 5 * 60 * 1000,
        schedule: 15 * 60 * 1000
    };

    /* ═══════════════════════════════════════════════
       STATE
       ═══════════════════════════════════════════════ */

    /* The first season with the current 32-team, eight-division shape.
       Before 2002 the standings view's four-divisions-per-conference
       layout simply is not what the league looked like. */
    var FIRST_SEASON = 2002;

    var state = {
        view: 'week',
        year: null,
        /* The season the league is actually in, as distinct from the one
           being looked at. Seeded once, from the bare scoreboard call. */
        currentYear: null,
        seasonType: null,
        week: null,
        /* Where the season actually is right now, so the rail can mark it
           and the "this week" reset has somewhere to go back to. */
        nowType: null,
        nowWeek: null,
        /* Flat, ordered list of navigable weeks across season types. */
        weeks: [],
        teamId: null,
        conference: 'AFC',
        /* The team whose playoff card is open, if one is. */
        cardTeam: null
    };

    var pollTimer = null;
    var stage = document.getElementById('stage');
    var announcer = document.getElementById('announce');
    var seasonLabel = document.getElementById('season-label');
    var slug = document.getElementById('slug');

    /* One short line for a screen reader after each render, in place of
       making the whole panel a live region. A refresh that comes to the same
       line leaves it alone, so as not to have it read out again. */
    function announce(msg) {
        if (announcer && announcer.textContent !== msg) { announcer.textContent = msg; }
    }

    /* The panel is shared by four views that all wait on the network, so
       whoever answers last would win. Every render takes a turn and checks it
       is still the latest before touching the panel: a slow table can no
       longer land on top of the tab the reader has since moved to. */
    var turn = 0;

    function takeTurn() {
        var mine = ++turn;
        return function () { return mine === turn; };
    }

    /* How long until the scoreboard is worth another look, or null for never:
       every `often` while a game is on, and at kickoff when one is due today.
       ESPN can be slow to call a game started, so a kickoff just gone still
       counts as due. */
    var DAY = 24 * 60 * 60 * 1000;

    function nextLook(events, often) {
        var wait = null;
        (events || []).forEach(function (ev) {
            var st = (ev.status && ev.status.type) || {};
            var due = null;
            if (st.state === 'in') { due = often; }
            else if (st.state === 'pre' && hasTime((ev.competitions && ev.competitions[0]) || {})) {
                var left = new Date(ev.date) - Date.now();
                if (left < DAY && left > -DAY / 8) { due = Math.max(often, left); }
            }
            if (due !== null && (wait === null || due < wait)) { wait = due; }
        });
        return wait;
    }

    /* ═══════════════════════════════════════════════
       SMALL HELPERS
       ═══════════════════════════════════════════════ */

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function el(html) {
        var t = document.createElement('template');
        t.innerHTML = html.trim();
        return t.content;
    }

    /* The middle box at the head of the sheet: what this sheet is, a line under
       it, and arrows where there is a next and a previous one. It is left
       alone when nothing in it has changed, so a score refresh never takes
       an arrow out from under the reader. */
    function setSlug(title, sub, step) {
        function arrow(by) {
            var word = by < 0 ? 'Previous ' : 'Next ';
            return '<button type="button" class="step" data-' + step.kind + '-step="' + by + '" aria-label="' + word + step.kind + '"' +
                ((by < 0 ? step.prev : step.next) ? '' : ' disabled') + '>' + (by < 0 ? '&#8249;' : '&#8250;') + '</button>';
        }
        var html = (step ? arrow(-1) : '') +
            '<div class="slug-t"><h2' + (title.length > 13 ? ' class="is-long"' : '') + '>' + esc(title) + '</h2>' +
            (sub ? '<p>' + esc(sub) + '</p>' : '') + '</div>' + (step ? arrow(1) : '');
        if (setSlug.last === html) { return; }
        var on = slug.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
        slug.innerHTML = setSlug.last = html;
        if (on) {
            var again = slug.querySelector('[aria-label="' + on + '"]');
            if (again) { again.focus({ preventScroll: true }); }
        }
    }

    /* The coach's pen: a ring round a followed team's game. */
    var RING = '<svg class="ring" viewBox="0 0 400 60" preserveAspectRatio="none" aria-hidden="true" focusable="false">' +
        '<path d="M30 12C120 1 330 0 384 17c22 12 6 33-60 38C220 63 60 61 18 44-8 31 14 10 96 6"/></svg>';

    /* ── Teams the reader follows ──

       Kept in this browser and nowhere else. Storage can be off, and then a
       team is followed for as long as the page is open. */
    var FOLLOW_KEY = 'mkc:follow', followed = [];
    try { followed = (JSON.parse(localStorage.getItem(FOLLOW_KEY)) || []).map(String); } catch (e) { /* none kept */ }

    function follows(id) { return followed.indexOf(String(id)) >= 0; }

    function setFollow(id, on) {
        followed = followed.filter(function (x) { return x !== String(id); });
        if (on) { followed.push(String(id)); }
        try { localStorage.setItem(FOLLOW_KEY, JSON.stringify(followed)); } catch (e) { /* it works without */ }
    }

    /* Blocks laid two abreast. Neighbors share a pair of columns, split where
       the two come out nearest to the same height, and a tall block takes the
       whole width and runs in two columns of its own. One with nothing to
       stand beside puts its bar where the other would have been. */
    function pack(blocks) {
        var out = '', run = [];
        function rows(list) { return list.reduce(function (n, b) { return n + b.rows + 1; }, 0); }
        function lone(b) { return b.html.replace('class="block', 'class="block is-lone'); }
        function html(list) { return '<div>' + list.map(function (b) { return b.html; }).join('') + '</div>'; }
        function flush() {
            if (run.length < 2) { out += run.length ? lone(run[0]) : ''; run = []; return; }
            var cut = 1, least = Infinity;
            for (var i = 1; i < run.length; i++) {
                var gap = Math.abs(rows(run.slice(0, i)) - rows(run.slice(i)));
                if (gap < least) { least = gap; cut = i; }
            }
            out += '<div class="pair">' + html(run.slice(0, cut)) + html(run.slice(cut)) + '</div>';
            run = [];
        }
        blocks.forEach(function (b) {
            if (b.wide || b.apart) { flush(); out += b.apart ? lone(b) : b.html; } else { run.push(b); }
        });
        flush();
        return '<div class="blocks">' + out + '</div>';
    }

    /* A team's own colour, as ESPN has it. The sheet is white, so unlike a dark
       page it needs no lightening. */
    function teamColor(hex, altHex) {
        var c = normalizeHex(hex) || normalizeHex(altHex);
        return c ? '#' + c : '#10232e';
    }

    /* White or ink, whichever reads better on a colour. */
    function inkOn(color) {
        var c = normalizeHex(color) || '10232e';
        var l = [0, 2, 4].map(function (i) {
            var v = parseInt(c.substr(i, 2), 16) / 255;
            return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] > 0.3 ? '#10232e' : '#ffffff';
    }

    function normalizeHex(h) {
        if (!h) { return null; }
        h = String(h).replace('#', '').trim();
        if (!/^[0-9a-fA-F]{6}$/.test(h)) { return null; }
        return h;
    }

    /* ── Dates, in the reader's own zone ───────────────────────── */

    var fmtTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
    var fmtDayShort = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    var fmtWeekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
    var fmtDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
    var fmtKey = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });

    function zoneLabel() {
        try {
            var parts = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(new Date());
            for (var i = 0; i < parts.length; i++) {
                if (parts[i].type === 'timeZoneName') { return parts[i].value; }
            }
        } catch (e) { /* fall through */ }
        return 'local time';
    }

    function dayKey(d) { return fmtKey.format(d); }

    /* ═══════════════════════════════════════════════
       FETCH + CACHE

       sessionStorage, so flipping between tabs and weeks in one
       sitting costs nothing, and a new visit starts fresh. Every
       access is guarded: private windows and blocked site data
       make these throw, and a scoreboard is not worth a crash.
       ═══════════════════════════════════════════════ */

    function cacheGet(key, ttl) {
        try {
            var raw = sessionStorage.getItem(key);
            if (!raw) { return null; }
            var box = JSON.parse(raw);
            if (!box || (Date.now() - box.t) > ttl) { return null; }
            return box.v;
        } catch (e) { return null; }
    }

    function cacheSet(key, value) {
        try {
            sessionStorage.setItem(key, JSON.stringify({ t: Date.now(), v: value }));
        } catch (e) { /* quota or disabled — the page works without it */ }
    }

    function getJSON(url, ttl, force) {
        var key = 'mkc:' + url;
        if (!force) {
            var hit = cacheGet(key, ttl);
            if (hit) { return Promise.resolve(hit); }
        }
        return fetchJSON(url).then(function (data) {
            cacheSet(key, data);
            return data;
        });
    }

    function fetchJSON(url) {
        return fetch(url, { mode: 'cors', credentials: 'omit' }).then(function (r) {
            if (!r.ok) { throw new Error('HTTP ' + r.status); }
            return r.json();
        });
    }

    /* ═══════════════════════════════════════════════
       RENDER HELPERS
       ═══════════════════════════════════════════════ */

    function showLoading() {
        stage.setAttribute('aria-busy', 'true');
        stage.innerHTML = '<div class="count" role="status" aria-label="Loading">' +
            '<span></span><span></span><span></span></div>';
    }

    function showError(message, retry) {
        stage.setAttribute('aria-busy', 'false');
        stage.innerHTML = '<div class="state">' +
            '<p class="state-title">No signal from the line</p>' +
            '<p>' + esc(message) + '</p>' +
            '<button type="button" data-retry>Try again</button>' +
            '</div>';
        var btn = stage.querySelector('[data-retry]');
        if (btn) { btn.addEventListener('click', retry); }
    }

    /* The scoreboard serves /500/scoreboard/ne.png and the standings serve
       /500/ne.png — different artwork for the same team, so a club looks
       like two clubs depending on which tab you came from. Collapse every
       ESPN logo URL onto the plain /500/ form. */
    function normalizeLogo(url) {
        if (!url) { return url; }
        return String(url)
            .replace('/500/scoreboard/', '/500/')
            .replace('/500-dark/', '/500/');
    }

    function logoImg(url, abbr, cls) {
        url = normalizeLogo(url);
        if (!url) {
            return '<span class="' + cls + '-fallback">' + esc(abbr || '') + '</span>';
        }
        return '<img class="' + cls + '" src="' + esc(url) + '" alt="" loading="lazy" decoding="async" ' +
            'onerror="this.replaceWith(Object.assign(document.createElement(\'span\'),' +
            '{className:\'' + cls + '-fallback\',textContent:' + JSON.stringify(String(abbr || '')) + '}))">';
    }

    /* ═══════════════════════════════════════════════
       SEASON CALENDAR

       The scoreboard hands back the whole calendar. Flatten it into
       one ordered list of weeks so prev / next walks straight from
       Week 18 into the Wild Card round without special-casing.
       Preseason is left out unless the season is actually in it.
       ═══════════════════════════════════════════════ */

    function buildWeeks(calendar, nowType) {
        var out = [];
        (calendar || []).forEach(function (section) {
            var type = parseInt(section.value, 10);
            if (!type || type === 4) { return; }
            if (type === 1 && nowType !== 1) { return; }
            (section.entries || []).forEach(function (entry) {
                out.push({
                    type: type,
                    week: parseInt(entry.value, 10),
                    label: entry.label || ('Week ' + entry.value),
                    short: entry.alternateLabel || entry.label || '',
                    detail: entry.detail || '',
                    start: entry.startDate,
                    end: entry.endDate
                });
            });
        });
        return out;
    }

    /* ═══════════════════════════════════════════════
       SEASON
       ═══════════════════════════════════════════════ */

    function isCurrentSeason() {
        return state.year != null && state.year === state.currentYear;
    }

    function paintSeasonBar() {
        if (!seasonLabel) { return; }
        var y = state.year;
        if (y == null) { return; }
        seasonLabel.textContent = y + ' season';
        seasonLabel.classList.toggle('is-past', !isCurrentSeason());

        document.querySelectorAll('[data-season]').forEach(function (b) {
            var step = parseInt(b.dataset.season, 10);
            var target = y + step;
            b.disabled = (target < FIRST_SEASON ||
                (state.currentYear != null && target > state.currentYear));
        });
    }

    function stepSeason(delta) {
        if (state.year == null || state.currentYear == null) { return; }
        var target = state.year + delta;
        if (target < FIRST_SEASON || target > state.currentYear) { return; }
        state.year = target;

        /* Returning to the live season lands on the week the league is in;
           any other season opens at its Week 1, since "now" means nothing
           there. The week list is rebuilt from whatever the next response
           carries, so no stale calendar survives the jump. */
        if (isCurrentSeason()) {
            state.seasonType = state.nowType;
            state.week = state.nowWeek;
        } else {
            state.seasonType = 2;
            state.week = 1;
        }
        state.weeks = [];

        paintSeasonBar();
        switchView(state.view);
    }

    function weekIndex(type, week) {
        for (var i = 0; i < state.weeks.length; i++) {
            if (state.weeks[i].type === type && state.weeks[i].week === week) { return i; }
        }
        return -1;
    }

    /* ═══════════════════════════════════════════════
       WEEK VIEW
       ═══════════════════════════════════════════════ */

    function scoreboardURL(type, week) {
        if (type === undefined) { type = state.seasonType; week = state.week; }
        /* Bare, the endpoint answers with whatever week the league is in,
           which is exactly this page's default. Asking for that same week
           explicitly would be a second URL for identical data and a second
           network trip, so the live week keeps using the bare form and
           shares its cache entry with the boot request. */
        if (week == null) { return SITE + '/scoreboard'; }
        if (isCurrentSeason() && type === state.nowType && week === state.nowWeek) {
            return SITE + '/scoreboard';
        }
        return SITE + '/scoreboard?dates=' + state.year +
            '&seasontype=' + type + '&week=' + week;
    }

    /* `showing` is for the refresh the page does by itself: the games already
       on screen, which stay there until there is something newer to put in
       their place, and stay for good if there isn't. */
    function renderWeek(force, showing) {
        var current = takeTurn();
        clearTimeout(pollTimer);
        if (!showing) { weekSlug(); showLoading(); }
        getJSON(scoreboardURL(), TTL.scoreboard, force).then(function (data) {
            if (!current()) { return; }
            var league = (data.leagues && data.leagues[0]) || {};

            /* Every scoreboard response carries the calendar for the season
               it answered for, so the week list is rebuilt from the answer
               rather than cached across a season change. */
            var weeks = buildWeeks(league.calendar, isCurrentSeason() ? state.nowType : 2);
            if (weeks.length) { state.weeks = weeks; }

            /* A hand-edited or stale link can name a week this season does
               not have — 2011 had seventeen, not eighteen. Snap to a real
               one and re-render rather than leaving both arrows disabled on
               an empty slate with no way out. The one it snaps to is on the
               list, so this can't go round twice. */
            if (state.weeks.length && weekIndex(state.seasonType, state.week) < 0) {
                state.seasonType = state.weeks[0].type;
                state.week = state.weeks[0].week;
                renderWeek(force);
                return;
            }

            paintSeasonBar();
            /* The slate is drawn again whole, so whichever button the reader
               was on is found again by its place among them. A week picked off
               the rail keeps the reader on the rail. */
            var at = showing ? Array.prototype.indexOf.call(stage.querySelectorAll('button'), document.activeElement) : -1;
            paintWeek(data.events || [], data.week || {});
            nameNext(current);
            if (onRail) {
                var cell = stage.querySelector('.rail [aria-current]');
                if (cell) { cell.focus({ preventScroll: true }); }
                onRail = false;
            }
            if (at >= 0 && stage.querySelectorAll('button')[at]) {
                stage.querySelectorAll('button')[at].focus({ preventScroll: true });
            }
            writeHash();
            poll(data.events || []);
        }).catch(function (err) {
            if (!current()) { return; }
            if (showing) { poll(showing); return; }
            showError('Could not reach the scoreboard (' + err.message + '). It may be a moment ' +
                'of upstream trouble rather than anything on this end.', function () { renderWeek(true); });
        });
    }

    /* "17", "WC", "SB": what a week is called in a box this small. */
    var SHORT_ROUNDS = [[/wild/i, 'WC'], [/divis/i, 'DIV'], [/conf/i, 'CONF'], [/pro bowl/i, 'PB'], [/super/i, 'SB']];

    function weekShort(w) {
        if (w.type === 2) { return String(w.week); }
        for (var i = 0; w.type === 3 && i < SHORT_ROUNDS.length; i++) {
            if (SHORT_ROUNDS[i][0].test(w.label)) { return SHORT_ROUNDS[i][1]; }
        }
        return w.type === 1 ? 'P' + w.week : w.label;
    }

    function weekSlug() {
        var idx = weekIndex(state.seasonType, state.week);
        var meta = state.weeks[idx] || { label: 'Week ' + (state.week || ''), detail: '' };
        setSlug(meta.label, (meta.detail ? meta.detail.replace('-', '–') + ' · ' : '') + 'times in ' + zoneLabel(), {
            kind: 'week', prev: idx > 0, next: idx >= 0 && idx < state.weeks.length - 1
        });
        return meta;
    }

    function weekRail() {
        var live = isCurrentSeason();
        var strayed = live && !(state.seasonType === state.nowType && state.week === state.nowWeek);
        var past = true;
        var html = '<div class="rail" role="group" aria-label="Jump to week">';
        state.weeks.forEach(function (w) {
            var isNow = live && (w.type === state.nowType && w.week === state.nowWeek);
            var isSel = (w.type === state.seasonType && w.week === state.week);
            if (isNow) { past = false; }
            html += '<button type="button" class="cell' + (w.type === 2 ? '' : ' is-wide') + (isNow ? ' is-now' : '') +
                (live && past ? ' is-past' : '') + '"' +
                ' data-type="' + w.type + '" data-week="' + w.week + '"' +
                (isSel ? ' aria-current="true"' : '') +
                ' aria-label="' + esc(w.label) + '"' +
                ' title="' + esc(w.label) + (w.detail ? ' · ' + esc(w.detail) : '') + '">' + esc(weekShort(w)) + '</button>';
        });
        return html + (strayed ? '<button type="button" class="cell is-back" data-now>This week</button>' : '') + '</div>';
    }

    /* On a phone the boxes run off the side, so bring the chosen one in. */
    function centerRail() {
        var rail = stage.querySelector('.rail');
        var on = rail && rail.querySelector('[aria-current]');
        if (on) { rail.scrollLeft = on.offsetLeft - rail.offsetLeft - (rail.clientWidth - on.offsetWidth) / 2; }
    }

    /* Group by the reader's local calendar day, not ESPN's. A 8:15pm
       Monday kickoff on the west coast is still Monday; the same game
       is Tuesday 01:15 UTC, and grouping on the raw date would file it
       under a day nobody watched it on.

       A crowded day is split again into the league's own windows, which on a
       Sunday comes out as early, late and night. They go by the clock in New
       York wherever the reader is. A game abroad is on a card of its own. */
    var fmtEastern = new Intl.DateTimeFormat('en-US', { hour: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York' });

    function windowAt(d) {
        var h = Number(fmtEastern.format(d));
        return h < 12 ? 'morning' : h < 15 ? 'early' : h < 18 ? 'late' : 'night';
    }

    /* The countries the league has played in. ESPN names the country on every
       game abroad, so a new one still gets its own card, only without a flag
       until it has one here and in the css. */
    var FLAGS = ['Australia', 'Brazil', 'Canada', 'England', 'France', 'Germany', 'Ireland', 'Mexico', 'Spain'];

    function countryOf(comp) {
        var at = (comp.venue && comp.venue.address) || {};
        return at.country && at.country !== 'USA' ? at.country : '';
    }

    /* What a bar looks like. Sunday's are the stadium at the hour of kickoff. */
    function lookOf(at, country) {
        if (FLAGS.indexOf(country) >= 0) { return 'flag flag-' + country.toLowerCase(); }
        return at && at.getDay() === 0 ? 'sky sky-' + windowAt(at) : 'is-day';
    }

    function windowsOf(events) {
        var days = [], byKey = {}, out = [], undated = [];
        events.slice().sort(function (a, b) {
            return new Date(a.date) - new Date(b.date);
        }).forEach(function (ev) {
            var comp = (ev.competitions && ev.competitions[0]) || {};
            if (!hasTime(comp)) { undated.push(ev); return; }
            var k = dayKey(new Date(ev.date)), country = countryOf(comp);
            if (country) {
                var there = new Date(ev.date);
                out.push({ key: k, games: [ev], at: there, same: true, name: fmtWeekday.format(there) + ' in ' + country, look: lookOf(there, country) });
                return;
            }
            if (!byKey[k]) { byKey[k] = { key: k, games: [] }; days.push(byKey[k]); }
            byKey[k].games.push(ev);
        });
        days.forEach(function (day) {
            var parts = [];
            day.games.forEach(function (ev) {
                var last = parts[parts.length - 1], slot = windowAt(new Date(ev.date));
                if (!last || (day.games.length > 3 && slot !== last.slot)) {
                    last = { key: day.key, slot: slot, games: [] };
                    parts.push(last);
                }
                last.games.push(ev);
            });
            parts.forEach(function (p) {
                var at = new Date(p.games[0].date);
                p.at = at;
                p.same = p.games.every(function (ev) { return ev.date === p.games[0].date; });
                p.name = fmtWeekday.format(at) + (parts.length < 2 ? '' : ' ' + p.slot);
                p.look = lookOf(at) + (parts.length < 2 ? ' is-whole' : '');
                out.push(p);
            });
        });
        out.sort(function (a, b) { return a.at - b.at; });
        if (undated.length) { out.push({ key: '', games: undated, at: null, same: false, name: 'Day and time to come', look: lookOf(null) }); }
        return out;
    }

    /* Every followed team's game is circled, in any week. It only says "next
       game" on the one they really play next. That takes knowing they have
       nothing left before it: no game still to finish this week, or next week
       if the one on show comes after a bye. A team never sits out two weeks
       running, so further off than that it can't be the next one. */
    function nameNext(current) {
        var rows = stage.querySelectorAll('.game[data-mine]');
        if (!rows.length || !isCurrentSeason()) { return; }
        var now = weekIndex(state.nowType, state.nowWeek), on = weekIndex(state.seasonType, state.week);
        if (now < 0 || on < now || on - now > 2) { return; }

        Promise.all(state.weeks.slice(now, on).map(function (w) {
            return getJSON(scoreboardURL(w.type, w.week), TTL.scoreboard);
        })).then(function (before) {
            if (!current()) { return; }
            rows.forEach(function (row) {
                var next = row.dataset.state === 'pre' && row.dataset.mine.split(' ').some(function (id) {
                    return !before.some(function (data) {
                        return (data.events || []).some(function (ev) {
                            return ev.status.type.state !== 'post' && sidesOf(ev).some(function (c) { return String((c.team || {}).id) === id; });
                        });
                    });
                });
                if (next) { row.insertAdjacentHTML('beforeend', '<span class="hand">next game</span>'); }
            });
        }).catch(function () { /* the ring is still right without a word on it */ });
    }

    /* Away first, the way a matchup is spoken. */
    function sidesOf(ev) {
        var comp = (ev.competitions && ev.competitions[0]) || {};
        return (comp.competitors || []).slice().sort(function (a, b) {
            return (a.homeAway === 'home') - (b.homeAway === 'home');
        });
    }

    function paintWeek(events, weekMeta) {
        var meta = weekSlug(), html = weekRail();

        /* ── The slate ── */
        if (!events.length) {
            html += '<div class="state"><p class="state-title">Nothing on the card</p>' +
                '<p>No games are scheduled for this week.</p></div>';
        } else {
            var today = dayKey(new Date()), n = 0;
            html += pack(windowsOf(events).map(function (w) {
                var wide = w.games.length > 5;
                var when = !w.at ? '' : (w.key === today ? 'Today' : fmtDate.format(w.at)) +
                    (w.same ? ', ' : ', from ') + fmtTime.format(w.at);
                return {
                    rows: w.games.length, wide: wide,
                    html: '<section class="block ' + w.look + (wide ? ' is-split' : '') + '" style="--rows:' + w.games.length +
                        ';--half:' + Math.ceil(w.games.length / 2) + '"><h3 class="bar"><b>' + esc(w.name) + '</b><span>' + esc(when) + '</span></h3>' +
                        '<ol class="rows">' + w.games.map(function (ev, k) {
                            return gameRow(ev, ++n, w.same, wide && k >= Math.ceil(w.games.length / 2));
                        }).join('') + '</ol></section>'
                };
            }));
        }

        /* The scoreboard names the teams idle this week; a schedule page
           that cannot answer "why isn't my team on here" is half a page. */
        var byes = (weekMeta && weekMeta.teamsOnBye) || [];
        if (byes.length) {
            html += '<section class="block byes"><h3 class="bar"><b>On bye</b></h3><ul>';
            byes.forEach(function (t) {
                html += '<li>' + logoImg(t.logo, t.abbreviation, 'logo') +
                    esc(t.shortDisplayName || t.displayName || t.abbreviation || '') + '</li>';
            });
            html += '</ul></section>';
        }

        stage.innerHTML = html;
        stage.setAttribute('aria-busy', 'false');
        centerRail();
        announce(meta.label + ', ' + state.year + ' season. ' + (events.length ? events.length + ' games.' : 'No games.'));
    }

    /* One line a game: number, away, home, and the clock. The kickoff is left
       to the bar above when every game under it starts together. */
    function gameRow(ev, n, same, second) {
        var comp = (ev.competitions && ev.competitions[0]) || {};
        var sides = sidesOf(ev);
        if (sides.length < 2) { return ''; }

        var st = (ev.status && ev.status.type) || {};
        var odd = /^STATUS_(POSTPONED|CANCELED|SUSPENDED|DELAYED)$/.test(st.name || '');
        var live = st.state === 'in' && !odd;
        var done = st.state === 'post' && !odd;
        var net = broadcast(comp), when = '';
        var mine = sides.map(function (c) { return String((c.team || {}).id); }).filter(follows);

        if (odd) { when = '<span class="said">' + esc(st.shortDetail || st.description || 'TBD') + '</span>'; }
        else if (live) { when = '<span class="live">' + esc(liveClock(ev.status)) + '</span>'; }
        else if (done) { when = '<span class="said">' + esc(st.shortDetail || 'Final') + '</span>'; }
        else if (!hasTime(comp)) { when = '<span class="said">TBD</span>'; }
        else if (!same) { when = '<span class="kick">' + esc(fmtTime.format(new Date(ev.date))) + '</span>'; }

        return '<li class="row game' + (live ? ' is-live' : '') + (second ? ' is-second' : '') + '"' +
            (mine.length ? ' data-mine="' + esc(mine.join(' ')) + '" data-state="' + (odd ? 'off' : esc(st.state)) + '"' : '') + '><span class="no">' + n + '</span>' +
            teamCell(sides[0], live || done, done) + '<span class="at">at</span>' + teamCell(sides[1], live || done, done) +
            '<span class="end">' + when + (net && !done ? '<span class="net">' + esc(net) + '</span>' : '') + '</span>' +
            (mine.length ? RING + '<span class="sr-only">You follow this game.</span>' : '') + '</li>';
    }

    function teamCell(c, showScore, done) {
        var t = c.team || {}, rec = recordOf(c);
        /* Only dim a loser once the game is actually over — a team trailing
           at the half has not lost anything yet. */
        return '<span class="team' + (done && c.winner === false ? ' lost' : '') + '">' +
            logoImg(t.logo, t.abbreviation, 'logo') +
            '<b>' + esc(t.shortDisplayName || t.displayName || t.abbreviation || '') + '</b>' +
            (showScore ? '<span class="score">' + esc(c.score == null ? '' : c.score) + '</span>' :
                rec ? '<span class="rec">' + esc(rec) + '</span>' : '') + '</span>';
    }

    function recordOf(c) {
        var list = c.records || c.record || [];
        if (!Array.isArray(list)) { return ''; }
        for (var i = 0; i < list.length; i++) {
            var r = list[i];
            if (r.type === 'total' || r.name === 'overall') {
                return r.summary || r.displayValue || '';
            }
        }
        return (list[0] && (list[0].summary || list[0].displayValue)) || '';
    }

    function liveClock(status) {
        var st = status.type || {};
        if (st.name === 'STATUS_HALFTIME') { return 'Half'; }
        if (st.name === 'STATUS_END_PERIOD') { return 'End ' + ordinalPeriod(status.period); }
        var p = status.period || 0;
        var clock = status.displayClock || '';
        if (p > 4) { return (p > 5 ? 'OT' + (p - 4) : 'OT') + (clock ? ' ' + clock : ''); }
        return 'Q' + p + (clock ? ' ' + clock : '');
    }

    function ordinalPeriod(p) {
        if (p > 4) { return 'OT'; }
        return ['', '1st', '2nd', '3rd', '4th'][p] || '';
    }

    /* Late-season kickoffs are not set until the flex window closes, and
       ESPN fills the gap with a placeholder — every Week 18 game carries
       2027-01-10T05:00Z. Rendered naively that becomes a confident
       "11:00 PM" on a day that depends on the reader's time zone, which
       is worse than admitting the time is not known yet. */
    function hasTime(comp) {
        return comp.timeValid !== false;
    }

    function broadcast(comp) {
        var b = comp.broadcasts && comp.broadcasts[0];
        if (b && b.names && b.names.length) { return b.names.join('/'); }
        var g = comp.geoBroadcasts && comp.geoBroadcasts[0];
        if (g && g.media) { return g.media.shortName || g.media.name || ''; }
        /* A team's schedule spells it a third way. */
        if (b && b.media) { return b.media.shortName || ''; }
        return '';
    }

    var onRail = false;

    function goToWeek(type, week) {
        onRail = stage.contains(document.activeElement);
        state.seasonType = type;
        state.week = week;
        renderWeek();
    }

    /* A week with a game in progress refreshes itself, and one with a game
       due today starts to at kickoff. Every other week is static and is left
       alone. The timer is cleared on every render so switching views never
       leaves one running behind the page. */
    function poll(events) {
        clearTimeout(pollTimer);
        var wait = nextLook(events, 30000);
        if (wait === null) { return; }
        pollTimer = setTimeout(function () {
            if (document.hidden) { poll(events); } else { renderWeek(true, events); }
        }, wait);
    }

    /* ═══════════════════════════════════════════════
       STANDINGS VIEW

       level=3 nests the league as conference → division → team,
       which is the shape the standings are read in. The same
       response also groups all 32 teams by division, so the team
       picker is built from it rather than fetched separately.
       ═══════════════════════════════════════════════ */

    function standingsURL(year) {
        return WEB + '/standings?region=us&lang=en&contentorigin=espn&season=' + year +
            '&type=0&level=3&sort=winpercent';
    }

    function getStandings(force) {
        var year = state.year || new Date().getFullYear();
        return getJSON(standingsURL(year), TTL.standings, force);
    }

    function statOf(entry, name) {
        var stats = entry.stats || [];
        for (var i = 0; i < stats.length; i++) {
            if (stats[i].name === name || stats[i].type === name) { return stats[i]; }
        }
        return null;
    }

    function statVal(entry, name, fallback) {
        var s = statOf(entry, name);
        if (!s) { return fallback === undefined ? '—' : fallback; }
        return s.displayValue != null ? s.displayValue : s.value;
    }

    function statNum(entry, name) {
        var s = statOf(entry, name);
        return s && typeof s.value === 'number' ? s.value : 0;
    }

    /* ESPN returns each division worst-to-best regardless of the sort
       parameter, so the order has to be decided here.

       Prefer playoffSeed. It is a conference-wide seed, so within a
       division the lower seed is always the better-placed team, and it
       already encodes the NFL's real tiebreakers — head-to-head, division
       record, common games. Sorting on point differential instead gets
       genuine ties wrong: Carolina won the 2025 NFC South at 8-9 over two
       other 8-9 teams, and differential would have placed them third.

       The fall-back only runs when a division has no seeds yet, which is
       the case before a season has been played. */
    function sortEntries(entries) {
        var seeded = entries.length > 0 && entries.every(function (e) {
            return statNum(e, 'playoffSeed') > 0;
        });
        return entries.slice().sort(function (a, b) {
            if (seeded) {
                return statNum(a, 'playoffSeed') - statNum(b, 'playoffSeed');
            }
            var d = statNum(b, 'winPercent') - statNum(a, 'winPercent');
            if (d) { return d; }
            d = statNum(b, 'wins') - statNum(a, 'wins');
            if (d) { return d; }
            return statNum(b, 'pointDifferential') - statNum(a, 'pointDifferential');
        });
    }

    /* ESPN's letters for a place already won. */
    function clinched(e) { return /^[*xyz]/.test(String(statVal(e, 'clincher', ''))); }

    function recOf(e) {
        var t = statNum(e, 'ties');
        return statNum(e, 'wins') + '-' + statNum(e, 'losses') + (t ? '-' + t : '');
    }

    /* The table and the team list are the same shape: eight divisions, the AFC
       down the left and the NFC down the right. `one` draws a division. */
    function byConference(data, one) {
        return '<div class="confs" data-show="' + state.conference + '">' + (data.children || []).map(function (conf) {
            var afc = /^A/i.test(conf.abbreviation || conf.name || '');
            return '<div class="conf ' + (afc ? 'conf-afc is-red' : 'conf-nfc is-blue') + '">' + (conf.children || []).map(function (div) {
                var entries = sortEntries((div.standings && div.standings.entries) || []);
                return entries.length ? '<section class="block"><h3 class="bar"><b>' + esc(div.name || div.abbreviation || '') + '</b></h3>' +
                    one(entries) + '</section>' : '';
            }).join('') + '</div>';
        }).join('') + '</div>';
    }

    function renderStandings(force) {
        var current = takeTurn();
        setSlug('Standings', state.year + ', by division');
        showLoading();
        getStandings(force).then(function (data) {
            if (!current()) { return; }
            var all = [];
            (data.children || []).forEach(function (conf) {
                (conf.children || []).forEach(function (div) { all = all.concat((div.standings && div.standings.entries) || []); });
            });
            paintSeasonBar();

            if (!all.length) {
                stage.innerHTML = '<div class="state"><p class="state-title">Standings not posted yet</p>' +
                    '<p>The league has not published a table for this season.</p></div>';
                stage.setAttribute('aria-busy', 'false');
                writeHash();
                return;
            }

            /* Seeds go back to 2020 or so. Before that there are only the
               letters, and before a season starts there is neither. */
            var seeded = all.some(function (e) { return statNum(e, 'playoffSeed') > 0; });
            var anyIn = all.some(clinched), now = isCurrentSeason();

            /* Both conferences fit on a wide sheet. A phone shows one at a time,
               and this picks which. */
            var html = '<div class="pick" role="group" aria-label="Conference">' + ['AFC', 'NFC'].map(function (k) {
                return '<button type="button" data-conf="' + k + '" aria-pressed="' + (state.conference === k) + '">' + k + '</button>';
            }).join('') + '</div>';

            html += '<p class="note">' + (seeded ? 'The number is the team’s playoff seed' + (now ? ' today' : '') + '. ' : '') +
                (anyIn ? '<span class="no is-in" aria-hidden="true">' + (seeded ? '1' : 'In') + '</span> ' +
                    (now ? 'Filled in means they have clinched a spot. ' : 'Filled in means they made the playoffs. ') : '') +
                'Press a team for its season.</p>';

            html += byConference(data, function (entries) {
                return '<table class="stand"><thead><tr><th scope="col" class="c-no"><span class="sr-only">Seed</span></th>' +
                    '<th scope="col" class="c-team">Team</th>' +
                    '<th scope="col">W</th><th scope="col">L</th><th scope="col">T</th><th scope="col">Pct</th>' +
                    '<th scope="col" class="opt sit">Home</th><th scope="col" class="opt sit">Road</th><th scope="col" class="opt sit">Div</th>' +
                    '<th scope="col" class="opt">PF</th><th scope="col" class="opt">PA</th><th scope="col" class="opt">Diff</th>' +
                    '<th scope="col">Strk</th></tr></thead><tbody>' + entries.map(function (e) {
                    var t = e.team || {}, seed = statNum(e, 'playoffSeed'), isIn = clinched(e);
                    var logo = (t.logos && t.logos[0] && t.logos[0].href) || '';
                    var diff = statNum(e, 'pointDifferential'), strk = String(statVal(e, 'streak', ''));
                    return '<tr><td class="c-no"><span class="no' + (isIn ? ' is-in' : seed > 7 ? ' is-low' : '') + '">' +
                        (seed || (isIn ? 'In' : '')) + (isIn && seed ? '<span class="sr-only">, clinched</span>' : '') + '</span></td>' +
                        '<td class="c-team"><button type="button" data-team="' + esc(t.id) + '">' + logoImg(logo, t.abbreviation, 'logo') +
                        '<b>' + esc(t.shortDisplayName || t.displayName || '') + '</b></button></td>' +
                        '<td class="strong">' + esc(statVal(e, 'wins', 0)) + '</td>' +
                        '<td class="strong">' + esc(statVal(e, 'losses', 0)) + '</td>' +
                        '<td>' + esc(statVal(e, 'ties', 0)) + '</td>' +
                        '<td>' + esc(statVal(e, 'winPercent', '.000')) + '</td>' +
                        '<td class="opt sit">' + esc(statVal(e, 'Home')) + '</td>' +
                        '<td class="opt sit">' + esc(statVal(e, 'Road')) + '</td>' +
                        '<td class="opt sit">' + esc(statVal(e, 'vs. Div.')) + '</td>' +
                        '<td class="opt">' + esc(statVal(e, 'pointsFor', 0)) + '</td>' +
                        '<td class="opt">' + esc(statVal(e, 'pointsAgainst', 0)) + '</td>' +
                        '<td class="opt strong">' + (diff > 0 ? '+' : diff < 0 ? '−' : '') + Math.abs(diff) + '</td>' +
                        '<td class="' + (strk.charAt(0) === 'W' ? 'strong' : '') + '">' + esc(strk || '—') + '</td></tr>';
                }).join('') + '</tbody></table>';
            });

            stage.innerHTML = html;
            stage.setAttribute('aria-busy', 'false');
            announce('Standings, ' + state.year + ' season.');
            writeHash();
        }).catch(function (err) {
            if (!current()) { return; }
            showError('Could not load the standings (' + err.message + ').',
                function () { renderStandings(true); });
        });
    }

    /* Which of the two a phone is showing. Both are on the page already. */
    function showConference(k) {
        state.conference = k;
        stage.querySelector('.confs').dataset.show = k;
        stage.querySelectorAll('[data-conf]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.conf === k); });
        announce(k + ' standings.');
        writeHash();
    }

    /* ═══════════════════════════════════════════════
       TEAMS VIEW
       ═══════════════════════════════════════════════ */

    function renderTeams(force) {
        if (state.teamId) { return renderTeamSeason(force); }

        var current = takeTurn();
        setSlug('All teams', 'press one for its ' + state.year + ' season');
        showLoading();
        getStandings(force).then(function (data) {
            if (!current()) { return; }
            var html = byConference(data, function (entries) {
                return '<div class="four">' + entries.map(function (e) {
                    var t = e.team || {};
                    var logo = (t.logos && t.logos[0] && t.logos[0].href) || '';
                    return '<button type="button" data-team="' + esc(t.id) + '">' + logoImg(logo, t.abbreviation, 'logo') +
                        '<span><b>' + esc(t.shortDisplayName || t.displayName || '') + '</b><span class="rec">' + esc(recOf(e)) + '</span></span></button>';
                }).join('') + '</div>';
            });
            stage.innerHTML = '<div class="pickteam">' + html + '</div>';
            stage.setAttribute('aria-busy', 'false');
            paintSeasonBar();
            announce('All teams, ' + state.year + ' season.');
            writeHash();
        }).catch(function (err) {
            if (!current()) { return; }
            showError('Could not load the team list (' + err.message + ').',
                function () { renderTeams(true); });
        });
    }

    /* Every team in one row, a division at a time. Alphabetical inside it, so
       a team is in the same box whatever the standings do. */
    function teamList(data) {
        var list = [];
        ((data && data.children) || []).forEach(function (conf) {
            (conf.children || []).forEach(function (div) {
                var entries = (div.standings && div.standings.entries) || [];
                sortEntries(entries).map(function (e, i) {
                    return { id: String(e.team.id), team: e.team, entry: e, div: div.name || '', place: statNum(e, 'playoffSeed') > 0 ? i + 1 : 0 };
                }).sort(function (a, b) {
                    return (a.team.displayName || '') < (b.team.displayName || '') ? -1 : 1;
                }).forEach(function (x, i) { x.first = i === 0; list.push(x); });
            });
        });
        return list;
    }

    function openTeam(id) {
        state.teamId = id;
        if (state.view === 'teams') { renderTeamSeason(); } else { switchView('teams'); }
    }

    /* The teams either side of the one on show, for the arrows. */
    var neighbors = { '-1': null, '1': null };

    function teamScheduleURL(year, type) {
        return SITE + '/teams/' + state.teamId + '/schedule?season=' + year + '&seasontype=' + type;
    }

    function renderTeamSeason(force) {
        var current = takeTurn();
        showLoading();
        var year = state.year || new Date().getFullYear();

        /* The endpoint answers for one season type at a time and defaults to
           the regular season, so a team's playoff run is simply absent unless
           it is asked for separately. That gap is invisible in September and
           glaring the moment you look back at a finished season. The
           postseason call is allowed to fail on its own: a team that missed
           the playoffs, or a season still in progress, is not an error.

           So may the standings, which fill in the row of teams and the boxes
           beside the name. The schedule is still worth having without them.
           The record comes from there and not from the schedule's own summary,
           which is always this season's whatever year was asked for. */
        Promise.all([
            getJSON(teamScheduleURL(year, 2), TTL.schedule, force),
            getJSON(teamScheduleURL(year, 3), TTL.schedule, force)
                .catch(function () { return null; }),
            getStandings(force).catch(function () { return null; })
        ]).then(function (got) {
            if (!current()) { return; }
            var data = got[0], post = got[1], list = teamList(got[2]);
            var t = data.team || {}, name = t.name || t.shortDisplayName || t.displayName || 'Team';
            var at = -1;
            list.forEach(function (x, i) { if (x.id === String(state.teamId)) { at = i; } });
            var me = list[at] || null;
            neighbors['-1'] = at > 0 ? list[at - 1].id : null;
            neighbors['1'] = at >= 0 && at < list.length - 1 ? list[at + 1].id : null;

            setSlug(name, me ? recOf(me.entry) + ', ' + (me.place ? ordinal(me.place) + ' in the ' : '') + me.div : year + ' season',
                { kind: 'team', prev: !!neighbors['-1'], next: !!neighbors['1'] });

            var html = '<div class="rail rail-teams" role="group" aria-label="Jump to team">' +
                '<button type="button" class="cell is-back" data-allteams>All teams</button>' +
                list.map(function (x) {
                    var logo = (x.team.logos && x.team.logos[0] && x.team.logos[0].href) || '';
                    return '<button type="button" class="cell' + (x.first ? ' is-first' : '') + '" data-team="' + esc(x.id) + '"' +
                        (x === me ? ' aria-current="true"' : '') + ' aria-label="' + esc(x.team.displayName) + '" title="' + esc(x.team.displayName) + '">' +
                        logoImg(logo, x.team.abbreviation, 'logo') + '</button>';
                }).join('') + '</div>';

            var color = teamColor(t.color, t.alternateColor);
            html += '<header class="club" style="--team:' + color + ';--team-ink:' + inkOn(color) + '">' +
                '<div class="club-n">' + logoImg((t.logos && t.logos[0] && t.logos[0].href) || t.logo || '', t.abbreviation, 'club-logo') +
                '<h3>' + esc(t.displayName || name) + '</h3>' +
                '<label class="follow" title="Circles their game on the Week tab"><input type="checkbox" data-follow="' + esc(state.teamId) + '"' +
                (follows(state.teamId) ? ' checked' : '') + '><span>Follow<span class="follow-long"> this team</span></span></label></div>' + (me ? clubFacts(me) : '') + '</header>';

            var events = (data.events || []).map(function (e) { return tag(e, 2); });
            var after = ((post && post.events) || []).map(function (e) { return tag(e, 3); });
            [events, after].forEach(function (l) { l.sort(function (a, b) { return weekNum(a) - weekNum(b); }); });

            if (!events.length && !after.length) {
                html += '<div class="state"><p class="state-title">No schedule yet</p>' +
                    '<p>Nothing has been published for this team this season.</p></div>';
            } else {
                var bye = data.byeWeek ? parseInt(data.byeWeek, 10) : null, rows = [], placed = !bye;
                events.forEach(function (ev) {
                    if (!placed && weekNum(ev) > bye) { rows.push({ wk: bye, html: byeRow(bye) }); placed = true; }
                    rows.push({ wk: weekNum(ev), html: seasonRow(ev, t) });
                });
                if (!placed) { rows.push({ wk: bye, html: byeRow(bye) }); }

                var half = Math.ceil(rows.length / 2);
                var blocks = [rows.slice(0, half), rows.slice(half)].filter(function (l) { return l.length; }).map(function (l, i) {
                    return {
                        rows: l.length,
                        html: '<section class="block ' + (i ? 'is-blue' : 'is-red') + '" style="--rows:' + l.length + '"><h3 class="bar"><b>Weeks ' + l[0].wk + ' to ' + l[l.length - 1].wk +
                            '</b><span>' + (i ? 'Times in ' + esc(zoneLabel()) : esc(year) + ' season') + '</span></h3><ol class="rows">' +
                            l.map(function (r) { return r.html; }).join('') + '</ol></section>'
                    };
                });
                if (after.length) {
                    blocks.push({
                        rows: after.length, apart: true,
                        html: '<section class="block is-ink is-post" style="--rows:' + after.length + '"><h3 class="bar"><b>Playoffs</b><span>' + esc(howItEnded(after)) + '</span></h3><ol class="rows">' +
                            after.map(function (ev) { return seasonRow(ev, t); }).join('') + '</ol></section>'
                    });
                }
                html += pack(blocks);
            }

            stage.innerHTML = html;
            stage.setAttribute('aria-busy', 'false');
            centerRail();
            paintSeasonBar();
            announce((t.displayName || 'Team') + ', ' + year + ' season.');
            writeHash();
        }).catch(function (err) {
            if (!current()) { return; }
            showError('Could not load that team’s schedule (' + err.message + ').',
                function () { renderTeamSeason(true); });
        });
    }

    function ordinal(n) { return n + (['', 'st', 'nd', 'rd'][n] || 'th'); }

    /* A playoff run in a few words, off its last game played. */
    function howItEnded(games) {
        var last = null;
        games.forEach(function (ev) {
            var c = (ev.competitions && ev.competitions[0]) || {};
            if (c.status && c.status.type && c.status.type.completed) { last = ev; }
        });
        if (!last) { return ''; }
        var won = last.competitions[0].competitors.some(function (c) {
            return String((c.team || {}).id) === String(state.teamId) && c.winner === true;
        });
        var round = Math.min(weekNum(last), 4);
        if (won) { return round === 4 ? 'Won the Super Bowl' : 'Still playing'; }
        return 'Lost in the ' + ['', 'Wild Card round', 'Divisional round', 'conference championship', 'Super Bowl'][round];
    }

    /* The boxes beside a team's name, out of its line in the standings. */
    function clubFacts(me) {
        var e = me.entry, seed = statNum(e, 'playoffSeed'), diff = statNum(e, 'pointDifferential');
        return '<dl class="facts">' + [
            ['Record', recOf(e)],
            [me.div, me.place ? ordinal(me.place) : null],
            ['Playoff seed', seed || (clinched(e) ? 'In' : null)],
            ['Points', statVal(e, 'pointsFor', 0) + '–' + statVal(e, 'pointsAgainst', 0)],
            ['Difference', (diff > 0 ? '+' : diff < 0 ? '−' : '') + Math.abs(diff)],
            ['Streak', statVal(e, 'streak', '—')]
        ].filter(function (f) { return f[1] !== null; }).map(function (f) {
            return '<div><dt>' + esc(f[0]) + '</dt><dd>' + esc(f[1]) + '</dd></div>';
        }).join('') + '</dl>';
    }

    function weekNum(ev) {
        return (ev.week && ev.week.number) || 0;
    }

    function tag(ev, type) {
        ev._type = type;
        return ev;
    }

    /* The Super Bowl is week five in a year whose calendar has a Pro Bowl
       week and week four in one that hasn't. A team's schedule never lists
       the Pro Bowl itself, so either number can only mean the one game. */
    var POST_LABELS = ['', 'Wild Card', 'Divisional', 'Conf. title', 'Super Bowl', 'Super Bowl'];

    function byeRow(wk) {
        return '<li class="row played is-bye"><span class="no">' + esc(wk) + '</span><span class="day"></span><span class="vs"></span>' +
            '<span class="team"><b>Bye week</b></span><span class="by"></span><span class="end"></span></li>';
    }

    /* How it went, seen from midfield: a win drives right, a loss gives up
       ground to the left. Four touchdowns fill the bar. */
    function marginBar(by) {
        if (!by) { return ''; }
        return '<i class="' + (by > 0 ? 'is-up' : 'is-down') + '" style="width:' + (Math.min(28, Math.abs(by)) / 28 * 50).toFixed(1) + '%"' +
            ' title="' + (by > 0 ? 'Won' : 'Lost') + ' by ' + Math.abs(by) + '"></i>';
    }

    function seasonRow(ev, team) {
        var comp = (ev.competitions && ev.competitions[0]) || {};
        var me = null, opp = null;
        (comp.competitors || []).forEach(function (c) {
            if (String((c.team || {}).id) === String(team.id)) { me = c; } else { opp = c; }
        });
        if (!me || !opp) { return ''; }

        var ot = opp.team || {};
        var st = (comp.status && comp.status.type) || (ev.status && ev.status.type) || {};
        var when = new Date(ev.date), timed = hasTime(comp), net = broadcast(comp), res, by = '';

        if (st.state === 'post' && st.name === 'STATUS_FINAL') {
            var mine = scoreVal(me), theirs = scoreVal(opp);
            var wl = me.winner === true ? 'W' : (mine === theirs ? 'T' : 'L');
            by = marginBar(mine - theirs);
            /* Where that left them. The playoffs don't count toward it. */
            var after = ev._type === 2 ? recordOf(me) : '';
            res = '<span class="wl is-' + wl + '">' + wl + '</span><span class="score">' + esc(mine) + '–' + esc(theirs) + '</span>' +
                (after ? '<span class="rec">' + esc(after) + '</span>' : '');
        } else if (st.state === 'in') {
            res = '<span class="live">Playing now</span>';
        } else {
            res = '<span class="kick">' + (timed ? esc(fmtTime.format(when)) : 'TBD') + '</span>' +
                (net ? '<span class="net">' + esc(net) + '</span>' : '');
        }

        return '<li class="row played"><span class="no">' + esc(ev._type === 3 ? POST_LABELS[weekNum(ev)] || 'Playoffs' : weekNum(ev)) + '</span>' +
            '<span class="day">' + (timed ? esc(fmtDayShort.format(when)) : '') + '</span>' +
            '<span class="vs">' + (me.homeAway === 'home' ? 'vs' : 'at') + '</span>' +
            '<span class="team">' + logoImg(ot.logo || (ot.logos && ot.logos[0] && ot.logos[0].href), ot.abbreviation, 'logo') +
            '<b>' + esc(ot.shortDisplayName || ot.displayName || ot.abbreviation || '') + '</b></span>' +
            '<span class="by">' + by + '</span><span class="end">' + res + '</span></li>';
    }

    /* The two endpoints disagree on shape: the scoreboard sends a bare
       string, the team schedule sends an object. Take either. */
    function scoreVal(c) {
        if (c.score == null) { return ''; }
        if (typeof c.score === 'object') {
            return c.score.displayValue != null ? c.score.displayValue : c.score.value;
        }
        return c.score;
    }

    /* ═══════════════════════════════════════════════
       PLAYOFFS VIEW

       Lives in playoffs.js. It is handed what it needs from here
       rather than reaching for it.
       ═══════════════════════════════════════════════ */

    var playoffs = window.MKCPlayoffs({
        SITE: SITE, POWER: POWER, TTL: TTL,
        state: state, stage: stage,
        oddsURL: document.getElementById('odds-script').src,
        crown: document.querySelector('.nav-mark svg').outerHTML.replace('<svg', '<svg class="bk-crown"'),
        esc: esc, getJSON: getJSON, fetchJSON: fetchJSON, getStandings: getStandings,
        statVal: statVal, statNum: statNum, teamColor: teamColor, inkOn: inkOn,
        logoImg: logoImg, setSlug: setSlug,
        broadcast: broadcast, liveClock: liveClock,
        takeTurn: takeTurn, nextLook: nextLook,
        fmtDay: function (d) { return fmtDayShort.format(d); },
        fmtTime: function (d) { return fmtTime.format(d); },
        isCurrentSeason: isCurrentSeason, paintSeasonBar: paintSeasonBar,
        showLoading: showLoading, showError: showError, announce: announce, writeHash: writeHash,
        goToSeason: function (year) { stepSeason(year - state.year); },
        openTeam: openTeam
    });

    /* ═══════════════════════════════════════════════
       VIEW SWITCHING + ROUTING

       The hash makes any view shareable: #/2025/week/2/9 or
       #/2025/standings/NFC lands exactly there, and
       #/2026/playoffs/5 opens that team's card.

       replaceState, not pushState, and deliberately. Flipping
       through ten weeks would otherwise bury the page under ten
       history entries and the reader would press Back ten times
       to leave. The cost is that Back does not step between
       views — it exits the page, which is what a reference page
       reached from elsewhere should do.
       ═══════════════════════════════════════════════ */

    function switchView(view) {
        state.view = view;
        clearTimeout(pollTimer);
        playoffs.leave();
        if (view !== 'playoffs') { state.cardTeam = null; }

        document.querySelectorAll('.tab').forEach(function (t) {
            var on = t.dataset.view === view;
            t.setAttribute('aria-selected', on ? 'true' : 'false');
            if (on) { stage.setAttribute('aria-labelledby', t.id); }
        });

        /* Until boot() has settled which season this is there is nothing to
           draw a view from. It draws whichever one is chosen when it has. */
        if (state.currentYear == null) { return; }

        if (view === 'week') { renderWeek(); }
        else if (view === 'teams') {
            /* Until the team's own name is in. Going from one team to the next
               leaves the last one up instead, arrows and all. */
            if (state.teamId) { setSlug('Teams', state.year + ' season'); }
            renderTeams();
        }
        else if (view === 'playoffs') { playoffs.render(); }
        else { renderStandings(); }
    }

    var lastHash = null;

    function writeHash() {
        var y = state.year != null ? '/' + state.year : '';
        var h;
        if (state.view === 'week') { h = '#' + y + '/week/' + state.seasonType + '/' + state.week; }
        else if (state.view === 'teams') { h = '#' + y + (state.teamId ? '/team/' + state.teamId : '/teams'); }
        else if (state.view === 'playoffs') { h = '#' + y + '/playoffs' + (state.cardTeam ? '/' + state.cardTeam : ''); }
        else { h = '#' + y + '/standings/' + state.conference; }
        lastHash = h;
        if (location.hash !== h) {
            history.replaceState(null, '', h);
        }
    }

    /* replaceState does not fire hashchange, so this only runs when the hash
       changes for a reason of the reader's own — pasting a shared link into
       a tab that already has the page open, or stepping back into a history
       entry from before this load. Without it a pasted link quietly does
       nothing, which reads as a broken page rather than a no-op. */
    function onHashChange() {
        if (location.hash === lastHash) { return; }

        /* Clear anything the incoming link does not itself specify, so the
           link fully describes the view rather than inheriting leftovers. */
        state.teamId = null;
        state.cardTeam = null;
        state.week = null;
        state.seasonType = null;

        if (!readHash() || state.currentYear == null) { return; }

        if (state.year == null ||
            state.year > state.currentYear) {
            state.year = state.currentYear;
        }
        if (state.week == null) {
            if (isCurrentSeason()) {
                state.seasonType = state.nowType;
                state.week = state.nowWeek;
            } else {
                state.seasonType = 2;
                state.week = 1;
            }
        }

        state.weeks = [];
        paintSeasonBar();
        switchView(state.view);
    }

    function readHash() {
        var parts = (location.hash || '').replace(/^#\/?/, '').split('/').filter(Boolean);
        if (!parts.length) { return false; }

        /* A leading four-digit group is the season. Links written before
           the season selector existed have none, and still resolve — they
           just mean "the season the league is in". */
        if (/^\d{4}$/.test(parts[0])) {
            var y = parseInt(parts[0], 10);
            if (y >= FIRST_SEASON && y <= 2100) { state.year = y; }
            parts = parts.slice(1);
        }
        if (!parts.length) { return false; }

        if (parts[0] === 'week' && parts.length >= 3) {
            state.view = 'week';
            state.seasonType = parseInt(parts[1], 10);
            state.week = parseInt(parts[2], 10);
            return true;
        }
        if (parts[0] === 'team' && parts[1]) {
            state.view = 'teams';
            state.teamId = parts[1];
            return true;
        }
        if (parts[0] === 'teams') { state.view = 'teams'; state.teamId = null; return true; }
        if (parts[0] === 'playoffs') { state.view = 'playoffs'; state.cardTeam = parts[1] || null; return true; }
        if (parts[0] === 'standings') {
            state.view = 'standings';
            state.conference = (parts[1] || 'AFC').toUpperCase() === 'NFC' ? 'NFC' : 'AFC';
            return true;
        }
        return false;
    }

    /* ═══════════════════════════════════════════════
       BOOT
       ═══════════════════════════════════════════════ */

    function init() {
        document.querySelectorAll('.tab').forEach(function (t) {
            t.addEventListener('click', function () {
                /* Leaving Teams always returns to the picker, so coming back
                   does not strand the reader inside whichever team they last
                   looked at with no obvious way out. */
                if (t.dataset.view !== 'teams') { state.teamId = null; }
                switchView(t.dataset.view);
            });
        });

        /* Left / right arrows move between tabs, per the WAI-ARIA tabs pattern. */
        var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
        tabs.forEach(function (t, i) {
            t.addEventListener('keydown', function (e) {
                var next = e.key === 'ArrowRight' ? i + 1 : (e.key === 'ArrowLeft' ? i - 1 : null);
                if (next === null) { return; }
                e.preventDefault();
                var target = tabs[(next + tabs.length) % tabs.length];
                target.focus();
                target.click();
            });
        });

        document.querySelectorAll('[data-season]').forEach(function (b) {
            b.addEventListener('click', function () {
                stepSeason(parseInt(b.dataset.season, 10));
            });
        });

        /* One listener for the whole sheet, since the views redraw themselves
           and the head of it belongs to all of them. */
        document.querySelector('.sheet').addEventListener('click', function (e) {
            var b = e.target.closest('button');
            if (!b || b.disabled) { return; }
            var d = b.dataset;
            if (d.weekStep) {
                var to = state.weeks[weekIndex(state.seasonType, state.week) + parseInt(d.weekStep, 10)];
                if (to) { goToWeek(to.type, to.week); }
            }
            else if (d.week) { goToWeek(parseInt(d.type, 10), parseInt(d.week, 10)); }
            else if ('now' in d) { goToWeek(state.nowType, state.nowWeek); }
            else if (d.teamStep) { if (neighbors[d.teamStep]) { openTeam(neighbors[d.teamStep]); } }
            else if (d.team) { openTeam(d.team); }
            else if ('allteams' in d) { state.teamId = null; renderTeams(); }
            else if (d.conf) { showConference(d.conf); }
        });

        document.querySelector('.sheet').addEventListener('change', function (e) {
            var id = e.target.dataset.follow;
            if (!id) { return; }
            setFollow(id, e.target.checked);
            announce(e.target.checked ? 'Following. Their game is circled on the Week tab.' : 'No longer following.');
        });

        window.addEventListener('hashchange', onHashChange);

        readHash();
        boot();
    }

    /* Where the league actually is has to be settled before anything can
       render: the season selector's upper bound, the "this week" reset and
       the rail's now-marker all depend on it, and only the bare scoreboard
       call knows it. One request, cached, and the week view reuses it. */
    function boot() {
        setSlug({ teams: 'Teams', standings: 'Standings', playoffs: 'Playoff picture' }[state.view] || 'This week', '');
        showLoading();
        getJSON(SITE + '/scoreboard', TTL.scoreboard, false).then(function (data) {
            state.currentYear = (data.season && data.season.year) || new Date().getFullYear();
            state.nowType = (data.season && data.season.type) || 2;
            state.nowWeek = (data.week && data.week.number) || 1;

            if (state.year == null || state.year > state.currentYear) {
                state.year = state.currentYear;
            }

            /* A link that named a season but not a week opens that season at
               its start; the live season opens where the league is. */
            if (state.week == null) {
                if (isCurrentSeason()) {
                    state.seasonType = state.nowType;
                    state.week = state.nowWeek;
                } else {
                    state.seasonType = 2;
                    state.week = 1;
                }
            }

            paintSeasonBar();
            switchView(state.view);
        }).catch(function (err) {
            showError('Could not reach the scoreboard (' + err.message + '). It may be a moment ' +
                'of upstream trouble rather than anything on this end.', boot);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
