/* ═══════════════════════════════════════════════
   playoffs.js — /my-kings-cadence
   frontendneeded.com

   The Playoff picture tab, in three parts:

     the bracket   seven teams a side, one layer per round. A
                   layer stays a thin strip until a team has
                   reached it, the top seed's bye aside.
     the cards     the teams outside the bracket that can still
                   get in, with their chances.
     the path      a team's card opened up: a chart of the
                   results that decide those chances.

   A finished season is all bracket: the games were played, so
   there are no chances left to show.

   The odds are worked out on this page (see playoff-odds.js).
   ESPN supplies the standings, the results and a chance for
   each single game.

   Loaded before my-kings-cadence.js, which hands over the
   shared helpers and calls render() when the tab is opened.
   ═══════════════════════════════════════════════ */

(function (root) {
    'use strict';

    /* Seven teams a conference and one bye began with 2020. Before that it
       was six and two, which is a different bracket. */
    var FIRST_BRACKET = 2020;

    var ROUNDS = ['wc', 'div', 'conf', 'sb'];
    var ROUND_NAMES = {
        wc: 'Wild Card', div: 'Divisional', conf: 'Conference Championship', sb: 'Super Bowl'
    };
    var CONFS = ['AFC', 'NFC'];

    /* Who meets whom first, best seed on top. In this order the usual run
       of results draws its lines without crossing them. */
    var FIRST_ROUND = [[4, 5], [3, 6], [2, 7]];

    /* A result has to move a team's chance this far, one way against the
       other, before the path names the game. */
    var WORTH_NAMING = 0.1;

    /* With more games left than this the path stops counting wins and says
       who the team has to finish ahead of instead. */
    var NEAR = 4;

    var FIXTURE_LIFE = 7 * 24 * 60 * 60 * 1000;

    /* How often to look at the scoreboard while there is something to see on
       it, and how long to go on looking once something has changed: the
       standings and the clinched marks can come in after the final does. */
    var REFRESH = 60 * 1000;
    var SETTLE = 10 * 60 * 1000;

    var WORDS = ['none', 'one', 'two', 'three', 'four'];

    root.MKCPlayoffs = function (kit) {
        var O = root.MKCOdds;
        var esc = kit.esc, state = kit.state, stage = kit.stage;

        var model = null;      /* what is on screen */
        var timer = null;      /* the next look at the scoreboard */
        var settling = 0;      /* until when to keep looking regardless */
        var lastRun = null;    /* the last set of odds, and what they came from */
        var dialog = null;
        var shown = null;      /* the team it is open on */
        var goal = null;       /* which of its goals it is showing */

        /* ═══════════════════════════════════════════════
           LOADING
           ═══════════════════════════════════════════════ */

        /* The Super Bowl is the fourth or the fifth week of the postseason
           depending on whether that year's calendar has a Pro Bowl in it,
           so the week numbers are read off the calendar each time. */
        function postWeeks(data) {
            var weeks = { wc: 1, div: 2, conf: 3, sb: 5 };
            var league = (data && data.leagues && data.leagues[0]) || {};
            (league.calendar || []).forEach(function (section) {
                if (parseInt(section.value, 10) !== 3) { return; }
                (section.entries || []).forEach(function (e) {
                    var n = parseInt(e.value, 10);
                    if (/wild/i.test(e.label)) { weeks.wc = n; }
                    else if (/division/i.test(e.label)) { weeks.div = n; }
                    else if (/conference/i.test(e.label)) { weeks.conf = n; }
                    else if (/super/i.test(e.label)) { weeks.sb = n; }
                });
            });
            return weeks;
        }

        /* The four rounds' games. While a round is being played its games are
           the scoreboard's, which is asked for every minute anyway; the others
           hardly change. A round that won't load is only a missing date while
           the season is on, but once the field is set it would show games that
           were played as though they hadn't been, so then it stops the page. */
        function loadPost(year, board, phase, force) {
            function ask(week) {
                return kit.getJSON(kit.SITE + '/scoreboard?dates=' + year + '&seasontype=3&week=' + week, kit.TTL.schedule, force);
            }
            return (board ? Promise.resolve(board) : ask(1)).then(function (any) {
                var weeks = postWeeks(any);
                var on = board && board.season && board.season.type === 3 && board.week ? board.week.number : null;
                return Promise.all(ROUNDS.map(function (r) {
                    if (weeks[r] === on) { return board; }
                    return ask(weeks[r]).catch(function (e) {
                        if (phase === 'set') { throw e; }
                        return null;
                    });
                }));
            }).then(function (all) {
                var out = {};
                ROUNDS.forEach(function (r, i) { out[r] = (all[i] && all[i].events) || []; });
                return out;
            });
        }

        /* ESPN's own playoff machine: every result of the season so far, a
           chance for every game to come, and the team colours, which the
           standings leave out. Asked for once and shared, since the bracket
           wants the colours and the odds want the rest. */
        var machine = null, machineAge = 0;

        function loadMachine(force) {
            if (!machine || force || Date.now() - machineAge > kit.TTL.scoreboard) {
                var asked = kit.fetchJSON(kit.SITE + '/playoff-machine?region=us&lang=en&factor=predictor');
                asked.catch(function () { if (machine === asked) { machine = null; } });
                machineAge = Date.now();
                machine = asked;
            }
            return machine;
        }

        /* A finished bracket wants nothing else from it, and colours keep. */
        var colors = null;

        function loadColors(phase, force) {
            if (colors && phase === 'set') { return Promise.resolve(colors); }
            return loadMachine(force).then(function (data) {
                var found = {};
                (data.standings || []).forEach(function (conf) {
                    (conf.children || []).forEach(function (div) {
                        (div.entries || []).forEach(function (e) {
                            found[e.team.id] = kit.teamColor(e.team.color, e.team.alternateColor);
                        });
                    });
                });
                colors = found;
                return colors;
            }).catch(function () { return colors || {}; });
        }

        function num(v) { return parseInt(v, 10) || 0; }

        /* Everything about the odds is kept by a team's place in this list, so
           the place has to be the same every time. ESPN's own order isn't: it
           lists a division by record, and a result can shuffle it. */
        function buildTeams(standings) {
            var teams = [], byId = {};
            (standings.children || []).forEach(function (conf) {
                var c = /^A/i.test(conf.abbreviation || conf.name || '') ? 0 : 1;
                (conf.children || []).forEach(function (div, d) {
                    ((div.standings && div.standings.entries) || []).forEach(function (e) {
                        var t = e.team || {};
                        var w = num(kit.statVal(e, 'wins', 0));
                        var l = num(kit.statVal(e, 'losses', 0));
                        var tie = num(kit.statVal(e, 'ties', 0));
                        var team = {
                            id: String(t.id),
                            abbr: t.abbreviation || '',
                            name: t.shortDisplayName || t.displayName || t.abbreviation || '',
                            full: t.displayName || t.shortDisplayName || '',
                            logo: (t.logos && t.logos[0] && t.logos[0].href) || '',
                            conf: c,
                            div: c * 4 + d,
                            divName: div.name || CONFS[c],
                            seed: kit.statNum(e, 'playoffSeed'),
                            mark: String(kit.statVal(e, 'clincher', '')),
                            w: w, l: l, t: tie,
                            pct: (w + l + tie) ? (w + tie / 2) / (w + l + tie) : 0,
                            rec: w + '-' + l + (tie ? '-' + tie : '')
                        };
                        teams.push(team);
                        byId[team.id] = team;
                    });
                });
            });
            teams.sort(function (a, b) { return a.id - b.id; });
            teams.forEach(function (t, i) { t.i = i; });
            return { teams: teams, byId: byId };
        }

        function readGame(ev, byId) {
            var comp = (ev.competitions && ev.competitions[0]) || {};
            var st = (ev.status && ev.status.type) || {};
            var game = {
                date: new Date(ev.date), timed: comp.timeValid !== false,
                state: st.state || 'pre', final: st.state === 'post' && !!st.completed,
                label: st.shortDetail || '', status: ev.status, net: kit.broadcast(comp), sides: []
            };
            (comp.competitors || []).forEach(function (c) {
                var team = byId[String((c.team || {}).id)];
                if (team) { game.sides.push({ team: team, score: c.score, won: c.winner === true }); }
            });
            return game;
        }

        /* ═══════════════════════════════════════════════
           THE BRACKET AS DATA

           The league pairs teams again after the Wild Card round:
           the top seed plays the lowest seed left. So a winner's
           next opponent, and which game it goes into, may not be
           settled until the last game of the weekend. Until it is,
           the team is shown as through and waiting.
           ═══════════════════════════════════════════════ */

        function meeting(games, a, b) {
            for (var i = 0; i < games.length; i++) {
                var ids = games[i].sides.map(function (s) { return s.team.id; });
                if (a && b && ids.indexOf(a.id) >= 0 && ids.indexOf(b.id) >= 0) { return games[i]; }
            }
            return null;
        }

        function winnerOf(match) {
            if (!match.game || !match.game.final) { return null; }
            for (var i = 0; i < match.game.sides.length; i++) {
                if (match.game.sides[i].won) { return match.game.sides[i].team; }
            }
            return null;
        }

        function pair(games, a, b) {
            if (a && b && b.seed < a.seed) { var x = a; a = b; b = x; }
            var m = { a: a || null, b: b || null, game: meeting(games, a, b) };
            m.winner = winnerOf(m);
            return m;
        }

        function buildSide(seeds, games) {
            var wc = FIRST_ROUND.map(function (p) { return pair(games.wc, seeds[p[0]], seeds[p[1]]); });
            var through = wc.map(function (m) { return m.winner; });
            var known = through.filter(Boolean);

            /* Every way the unfinished games can go. A place is only settled
               once it comes out the same in all of them. */
            var ways = [[]];
            wc.forEach(function (m, i) {
                var next = [];
                ways.forEach(function (way) {
                    (through[i] ? [through[i]] : [m.a, m.b]).forEach(function (t) { next.push(way.concat([t])); });
                });
                ways = next;
            });

            var guest = null, others = [], waiting = [];
            known.forEach(function (t) {
                var facesTop = ways.filter(function (way) {
                    return way.every(function (o) { return !o || o.seed <= t.seed; });
                }).length;
                if (facesTop === ways.length) { guest = t; }
                else if (facesTop === 0) { others.push(t); }
                else { waiting.push(t); }
            });

            var div = [
                pair(games.div, seeds[1], guest),
                pair(games.div, others[0], others[1])
            ];
            var conf = pair(games.conf, div[0].winner, div[1].winner);
            return {
                seeds: seeds, wc: wc, div: div, waiting: waiting, conf: conf,
                open: { div: known.length > 0, conf: !!(conf.a || conf.b) }
            };
        }

        function buildModel(built, post, colors, phase, year) {
            built.teams.forEach(function (t) { t.color = colors[t.id]; });
            var games = {};
            ROUNDS.forEach(function (r) {
                games[r] = post[r].map(function (ev) { return readGame(ev, built.byId); });
            });

            /* Before anyone has played a seed is only a place in a list. */
            var begun = built.teams.some(function (t) { return t.w + t.l + t.t > 0; });
            if (!begun) { built.teams.forEach(function (t) { t.seed = 0; }); }

            var seeds = [[], []];
            built.teams.forEach(function (t) {
                if (t.seed >= 1 && t.seed <= 7) { seeds[t.conf][t.seed] = t; }
            });

            var sides = [buildSide(seeds[0], games), buildSide(seeds[1], games)];
            var sb = pair(games.sb, sides[0].conf.winner, sides[1].conf.winner);
            /* AFC on the left whatever the seeds say, to match the page. */
            if (sb.a && sb.a.conf === 1) { var x = sb.a; sb.a = sb.b; sb.b = x; }

            return {
                year: year, phase: phase, begun: begun,
                teams: built.teams, byId: built.byId,
                games: games, sides: sides, sb: sb,
                /* Only in the race: working, then ready with odds, or failed
                   with a reason. */
                chances: 'working', odds: null, why: ''
            };
        }

        /* ── The odds ─────────────────────────────────────── */

        /* Who plays whom in every week. It is settled in May and it takes
           eighteen requests to collect, so this browser keeps the short
           form of it for a week at a time. */
        function loadFixtures(year, calendarWeeks) {
            var key = 'mkc:fixtures:1:' + year;
            try {
                var box = JSON.parse(localStorage.getItem(key));
                if (box && Date.now() - box.t < FIXTURE_LIFE) { return Promise.resolve(box.rows); }
            } catch (e) { /* none kept, or storage is off */ }

            return Promise.all(calendarWeeks.map(function (week) {
                return kit.fetchJSON(kit.SITE + '/scoreboard?dates=' + year + '&seasontype=2&week=' + week);
            })).then(function (all) {
                /* A week that came back empty would sit in here for days, with
                   every team's odds worked out from a season missing it. */
                if (!all.length || !all.every(function (d) { return d.events && d.events.length; })) {
                    throw new Error('the schedule came back incomplete');
                }
                var rows = [];
                all.forEach(function (data, i) {
                    (data.events || []).forEach(function (ev) {
                        var comp = ev.competitions[0], h = '', a = '';
                        if (ev.status.type.name === 'STATUS_CANCELED') { return; }
                        comp.competitors.forEach(function (c) {
                            if (c.homeAway === 'home') { h = c.team.id; } else { a = c.team.id; }
                        });
                        rows.push([ev.id, calendarWeeks[i], String(h), String(a), comp.neutralSite ? 1 : 0]);
                    });
                });
                try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), rows: rows })); }
                catch (e) { /* it works without */ }
                return rows;
            });
        }

        function loadPowerIndex(year) {
            return kit.fetchJSON(kit.POWER + '?region=us&lang=en&limit=50&season=' + year).then(function (d) {
                var out = {};
                (d.teams || []).forEach(function (t) {
                    (t.categories || []).forEach(function (c) {
                        if (c.name === 'fpi' && c.values) { out[t.team.id] = c.values[0]; }
                    });
                });
                return out;
            }).catch(function () { return {}; });
        }

        function regularWeeks(board) {
            var weeks = [];
            (((board.leagues && board.leagues[0]) || {}).calendar || []).forEach(function (s) {
                if (parseInt(s.value, 10) === 2) {
                    (s.entries || []).forEach(function (e) { weeks.push(parseInt(e.value, 10)); });
                }
            });
            return weeks;
        }

        function loadOdds(m) {
            var board = m.board;
            return Promise.all([
                loadFixtures(m.year, regularWeeks(board)),
                loadMachine()
            ]).then(function (both) {
                var said = {}, now = {};
                (both[1].events || []).forEach(function (e) { said[e.id] = e; });
                (board.events || []).forEach(function (e) { now[e.id] = e; });

                var needIndex = false;
                var games = both[0].map(function (row) {
                    var g = { id: row[0], week: row[1], neutral: !!row[4], r: null, p: null, live: false };
                    var home = m.byId[row[2]], away = m.byId[row[3]], e = said[g.id], ev = now[g.id];
                    if (!home || !away) { return null; }
                    g.h = home.i; g.a = away.i;

                    if (e && e.factor === 'ACTUAL' && e.outcome) {
                        g.r = { HOME: O.HOME, AWAY: O.AWAY, TIE: O.TIE }[e.outcome.type];
                        if (g.r === undefined) { g.r = null; }
                    }
                    /* This week's scoreboard knows about a final first. */
                    if (ev) {
                        var played = readGame(ev, m.byId);
                        g.live = played.state === 'in';
                        if (played.final) {
                            var winner = winnerOf({ game: played });
                            g.r = winner ? (winner === home ? O.HOME : O.AWAY) : O.TIE;
                        }
                    }
                    if (g.r === null) {
                        var hp = e && e.predictor ? parseFloat(e.predictor.homeTeam.gameProjection) : NaN;
                        var ap = e && e.predictor ? parseFloat(e.predictor.awayTeam.gameProjection) : NaN;
                        if (hp + ap > 0) { g.p = hp / (hp + ap); } else { needIndex = true; }
                    }
                    return g;
                }).filter(Boolean);

                return (needIndex ? loadPowerIndex(m.year) : Promise.resolve({})).then(function (index) {
                    games.forEach(function (g) {
                        if (g.r === null && g.p === null) {
                            g.p = O.chance(index[m.teams[g.h].id] || 0, index[m.teams[g.a].id] || 0, g.neutral);
                        }
                    });
                    return runOdds(m.teams, games);
                });
            });
        }

        function runOdds(teams, games) {
            var key = games.map(function (g) { return g.r === null ? g.p.toFixed(3) : g.r; }).join();
            if (lastRun && lastRun.key === key) {
                lastRun.odds.games = games;
                return Promise.resolve(lastRun.odds);
            }
            var slim = teams.map(function (t) { return { conf: t.conf, div: t.div }; });

            function finish(sim) {
                var odds = {
                    sim: sim, games: games,
                    team: teams.map(function (_, i) { return O.summary(sim, i); })
                };
                lastRun = { key: key, odds: odds };
                return odds;
            }

            return new Promise(function (resolve, reject) {
                var worker;
                try { worker = new Worker(kit.oddsURL); } catch (e) { reject(e); return; }
                worker.onmessage = function (e) { worker.terminate(); resolve(e.data); };
                worker.onerror = function (e) { worker.terminate(); reject(e); };
                worker.postMessage({ teams: slim, games: games });
            }).catch(function () {
                /* No worker to be had: a blink of a stall beats no odds. */
                return O.run(slim, games);
            }).then(finish);
        }

        /* ═══════════════════════════════════════════════
           WHAT IS SETTLED

           Only the league's own word, by way of ESPN's letters in
           the standings. The odds never settle anything, not even
           once they have tried every ending, because they leave out
           ties, and a tie can be the one thing that puts a team through.
           ═══════════════════════════════════════════════ */

        function settled(m, team, what) {
            var mark = team.mark;
            var top = mark.indexOf('*') === 0, div = top || mark === 'z';
            if (mark === 'e') { return 'no'; }
            if (what === 'playoffs' && (div || mark === 'x' || mark === 'y')) { return 'yes'; }
            if (what === 'division' && div) { return 'yes'; }
            if (what === 'top' && top) { return 'yes'; }

            var taken = m.teams.some(function (o) {
                if (o === team) { return false; }
                var oTop = o.mark.indexOf('*') === 0;
                return (what === 'division' && o.div === team.div && (oTop || o.mark === 'z')) ||
                    (what === 'top' && o.conf === team.conf && oTop);
            });
            return taken ? 'no' : null;
        }

        function pct(p, exact) {
            if (exact && p > 1 - 1e-9) { return '100%'; }
            if (exact && p < 1e-9) { return '0%'; }
            if (p >= 0.995) { return '>99%'; }
            if (p < 0.005) { return '<1%'; }
            return Math.round(p * 100) + '%';
        }

        function oddsOf(m, team, what) {
            return m.odds ? m.odds.team[team.i][what] : null;
        }

        /* ═══════════════════════════════════════════════
           DRAWING THE BRACKET
           ═══════════════════════════════════════════════ */

        var etDay = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
        var localDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

        /* A game without a kickoff yet carries midnight in New York as a
           placeholder, so its day has to be read there: anywhere further
           west it would come out as the night before. */
        function dayOf(g) { return (g.timed ? localDay : etDay).format(g.date); }

        function datesOf(games) {
            var sorted = games.slice().sort(function (a, b) { return a.date - b.date; });
            if (!sorted.length) { return ''; }
            var from = dayOf(sorted[0]), to = dayOf(sorted[sorted.length - 1]);
            if (from === to) { return from; }
            var f = from.split(' '), t = to.split(' ');
            return f[0] === t[0] ? from + '–' + t[1] : from + ' – ' + to;
        }

        function ordinal(n) {
            var tens = n % 100, ones = n % 10;
            if (tens > 10 && tens < 14) { return n + 'th'; }
            return n + (ones === 1 ? 'st' : ones === 2 ? 'nd' : ones === 3 ? 'rd' : 'th');
        }

        function sideIn(game, team) {
            if (!game || !team) { return null; }
            for (var i = 0; i < game.sides.length; i++) {
                if (game.sides[i].team === team) { return game.sides[i]; }
            }
            return null;
        }

        function slot(m, team, round, match) {
            if (!team) {
                return '<div class="bk-slot is-empty"><span class="bk-seed"></span>' +
                    '<span class="bk-who">To come</span></div>';
            }
            var game = match && match.game;
            /* A postponed game counts as neither, whatever its score says. */
            var started = game && (game.final || game.state === 'in');
            var side = sideIn(game, team);
            var cls = 'bk-slot', right = '', say = '';

            if (started && side) {
                if (match.winner) { cls += match.winner === team ? ' won' : ' lost'; }
                right = '<span class="bk-score">' + esc(side.score) + '</span>';
                say = ', ' + side.score + ' points';
            } else if (m.phase === 'race') {
                if (settled(m, team, 'playoffs') === 'yes') {
                    right = '<span class="bk-state is-in">In</span>';
                    say = ', clinched a playoff spot';
                } else {
                    cls += ' is-held';
                    var p = oddsOf(m, team, 'playoffs');
                    right = '<span class="bk-state">' + (p === null ? '&hellip;' : pct(p, m.odds.sim.exact)) + '</span>';
                    say = p === null ? '' : ', ' + pct(p, m.odds.sim.exact) + ' to make the playoffs';
                }
            }

            return '<button type="button" class="' + cls + '" data-po-team="' + esc(team.id) + '"' +
                ' data-at="' + round + '-' + esc(team.id) + '"' +
                (team.color ? ' style="--team:' + team.color + '"' : '') +
                ' aria-label="' + esc(team.seed + ' seed, ' + team.full + ', ' + team.rec + say) + '">' +
                '<span class="bk-seed">' + team.seed + '</span>' +
                kit.logoImg(team.logo, team.abbr, 'logo-sm') +
                '<span class="bk-who"><span class="bk-name">' + esc(team.name) + '</span>' +
                '<span class="bk-abbr">' + esc(team.abbr) + '</span>' +
                '<span class="bk-rec">' + esc(team.rec) + '</span></span>' +
                right + '</button>';
        }

        function matchup(m, match, round) {
            var g = match.game, when = '';
            if (g && g.state === 'in') {
                when = '<p class="bk-when is-live">' + esc(kit.liveClock(g.status)) + '</p>';
            } else if (g && g.final) {
                when = /OT/.test(g.label) ? '<p class="bk-when">Final, overtime</p>' : '';
            } else if (g && g.timed) {
                when = '<p class="bk-when">' + esc(kit.fmtDay(g.date) + ', ' + kit.fmtTime(g.date)) +
                    (g.net ? ' &middot; ' + esc(g.net) : '') + '</p>';
            }
            return '<div class="bk-game">' + slot(m, match.a, round, match) + slot(m, match.b, round, match) + when + '</div>';
        }

        function roundHead(m, round) {
            var dates = datesOf(m.games[round]);
            return '<h4 class="bk-h"><span class="bk-h-n">' + ROUND_NAMES[round] + '</span>' +
                (dates ? '<span class="bk-h-d">' + esc(dates) + '</span>' : '') + '</h4>';
        }

        function strip(m, round) {
            return '<div class="bk-round is-shut" data-round="' + round + '">' + roundHead(m, round) + '</div>';
        }

        function bracketSide(m, c) {
            var side = m.sides[c], top = side.seeds[1];
            var html = '<section class="bk-side bk-side-' + CONFS[c].toLowerCase() + '" aria-labelledby="bk-' + c + '">' +
                '<h3 class="bk-conf" id="bk-' + c + '">' + CONFS[c] + '</h3><div class="bk-rounds">';

            html += '<div class="bk-round" data-round="wc">' + roundHead(m, 'wc') + '<div class="bk-games">' +
                side.wc.map(function (match) { return matchup(m, match, 'wc'); }).join('') + '</div></div>';

            /* The top seed skips a round, so its place here is filled from the
               start. The rest of the layer waits for somebody to arrive. */
            html += '<div class="bk-round' + (side.open.div ? '' : ' is-bye') + '" data-round="div">' + roundHead(m, 'div') +
                '<div class="bk-games">';
            if (side.open.div) {
                html += side.div.filter(function (match, i) {
                    /* No empty second game while the teams for it are still waiting. */
                    return i === 0 || match.a || match.b || !side.waiting.length;
                }).map(function (match) { return matchup(m, match, 'div'); }).join('');
                if (side.waiting.length) {
                    html += '<div class="bk-wait"><p class="bk-note">Through. Who they play depends on the games left.</p>' +
                        side.waiting.map(function (t) { return slot(m, t, 'div', null); }).join('') + '</div>';
                }
            } else {
                html += '<div class="bk-game">' + slot(m, top, 'div', null) +
                    '<p class="bk-note">First-round bye. Then they play the lowest seed left.</p></div>';
            }
            html += '</div></div>';

            html += side.open.conf ?
                '<div class="bk-round" data-round="conf">' + roundHead(m, 'conf') + '<div class="bk-games">' +
                matchup(m, side.conf, 'conf') + '</div></div>' : strip(m, 'conf');

            return html + '</div></section>';
        }

        function bracketFinal(m) {
            if (!m.sb.a && !m.sb.b) {
                return '<section class="bk-final">' + strip(m, 'sb') + '</section>';
            }
            var champ = m.sb.winner;
            return '<section class="bk-final is-open"><div class="bk-round" data-round="sb">' + roundHead(m, 'sb') +
                '<div class="bk-games">' +
                (champ ? '<div class="bk-champ">' + kit.crown +
                    kit.logoImg(champ.logo, champ.abbr, 'bk-champ-logo') +
                    '<p class="bk-champ-n">' + esc(champ.name) + '</p><p class="bk-champ-s">Champions</p></div>' : '') +
                matchup(m, m.sb, 'sb') + '</div></div></section>';
        }

        function bracket(m) {
            var open = (m.sb.a || m.sb.b) ? 'sb' : (m.sides[0].open.conf || m.sides[1].open.conf) ? 'conf' :
                (m.sides[0].open.div || m.sides[1].open.div) ? 'div' : 'wc';
            return '<div class="bk" data-open="' + open + '"><svg class="bk-wires" aria-hidden="true" focusable="false"></svg>' +
                bracketSide(m, 0) + bracketSide(m, 1) + bracketFinal(m) + '</div>';
        }

        /* ── The lines ── */

        /* A path along right angles with every turn rounded off. */
        function wire(x1, y1, mid, x2, y2) {
            var dy = y2 - y1, r = Math.min(7, Math.abs(dy) / 2, Math.abs(mid - x1), Math.abs(x2 - mid));
            if (r < 1) { return 'M' + x1 + ' ' + y1 + 'H' + x2; }
            var h = x2 > x1 ? r : -r, v = dy > 0 ? r : -r;
            return 'M' + x1 + ' ' + y1 + 'H' + (mid - h) + 'q' + h + ' 0 ' + h + ' ' + v +
                'V' + (y2 - v) + 'q0 ' + v + ' ' + h + ' ' + v + 'H' + x2;
        }

        function orders(list) {
            if (list.length < 2) { return [list]; }
            var out = [];
            list.forEach(function (x, i) {
                orders(list.slice(0, i).concat(list.slice(i + 1))).forEach(function (rest) { out.push([x].concat(rest)); });
            });
            return out;
        }

        /* Each line turns in a column of its own in the gap, first to last from
           the side it starts on. A line that turns before another can still run
           along the same level as it, one arriving where the other sets out,
           and then the two read as one; so try every order and keep the one
           with the least of that, and then with the fewest crossings. */
        function untangle(lines) {
            var best = lines, least = Infinity;
            orders(lines).forEach(function (order) {
                var cost = 0;
                order.forEach(function (early, i) {
                    order.slice(i + 1).forEach(function (late) {
                        if (Math.abs(early.y2 - late.y1) < 5) { cost += 10; }
                        if ((late.y1 - early.y1) * (late.y1 - early.y2) < 0) { cost++; }
                        if ((early.y2 - late.y1) * (early.y2 - late.y2) < 0) { cost++; }
                    });
                });
                if (cost < least) { least = cost; best = order; }
            });
            return best;
        }

        /* From where a team won to where it plays next. Drawn only for a team
           whose next game is settled, because until then there is no line. */
        function drawWires() {
            var bk = stage.querySelector('.bk');
            var svg = bk && bk.querySelector('.bk-wires');
            if (!svg) { return; }
            svg.innerHTML = '';
            if (getComputedStyle(svg).display === 'none') { return; }

            var box = bk.getBoundingClientRect(), d = [];
            [['wc', 'div'], ['div', 'conf'], ['conf', 'sb']].forEach(function (step) {
                [0, 1].forEach(function (c) {
                    var lines = [];
                    bk.querySelectorAll('[data-at^="' + step[1] + '-"]').forEach(function (to) {
                        var team = model.byId[to.dataset.poTeam];
                        if (!team || team.conf !== c || to.closest('.bk-wait')) { return; }
                        var from = bk.querySelector('[data-at="' + step[0] + '-' + team.id + '"]');
                        if (!from) { return; }
                        var a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
                        lines.push({
                            x1: (c === 0 ? a.right : a.left) - box.left, y1: a.top + a.height / 2 - box.top,
                            x2: (c === 0 ? b.left : b.right) - box.left, y2: b.top + b.height / 2 - box.top
                        });
                    });
                    untangle(lines).forEach(function (l, i) {
                        var mid = l.x1 + (l.x2 - l.x1) * (i + 1) / (lines.length + 1);
                        d.push('<path d="' + wire(l.x1, l.y1, mid, l.x2, l.y2) + '"/>');
                    });
                });
            });
            svg.innerHTML = d.join('');
        }

        /* ═══════════════════════════════════════════════
           THE CARDS UNDER THE BRACKET
           ═══════════════════════════════════════════════ */

        function gamesLeft(m, team) {
            return m.odds.games.map(function (g, i) { return { g: g, i: i }; }).filter(function (x) {
                return x.g.r === null && (x.g.h === team.i || x.g.a === team.i);
            }).map(function (x) {
                var home = x.g.h === team.i;
                return {
                    i: x.i, week: x.g.week, live: x.g.live, home: home, neutral: x.g.neutral,
                    opp: m.teams[home ? x.g.a : x.g.h], win: home ? x.g.p : 1 - x.g.p
                };
            }).sort(function (a, b) { return a.week - b.week; });
        }

        /* What winning or losing one of its own games does for a team. */
        function ownSwing(m, team, what, game) {
            var s = O.swing(m.odds.sim, team.i, what, game.i);
            return game.home ? { win: s.home, lose: s.away } : { win: s.away, lose: s.home };
        }

        function nextLine(m, team) {
            var left = gamesLeft(m, team), exact = m.odds.sim.exact;
            if (!left.length) { return 'They have played their last game. The rest is up to other teams.'; }
            var g = left[0];
            var s = ownSwing(m, team, 'playoffs', g);
            var who = g.live ? 'They are playing the ' + g.opp.name + ' now.' :
                'Next: the ' + g.opp.name + (g.neutral ? '' : g.home ? ' at home' : ' away') + ', Week ' + g.week + '.';
            if (s.win === null || s.lose === null || Math.abs(s.win - s.lose) < 0.03) { return who; }
            return who + ' A win makes it ' + pct(s.win, exact) + ', a loss ' + pct(s.lose, exact) + '.';
        }

        function huntCard(m, team) {
            var p = m.odds.team[team.i], exact = m.odds.sim.exact, extra = '';
            [['division', 'to win the ' + team.divName], ['top', 'to take the top seed']].forEach(function (x) {
                if (p[x[0]] >= 0.005 && !settled(m, team, x[0])) {
                    extra += '<span class="pc-also"><b>' + pct(p[x[0]], exact) + '</b> ' + esc(x[1]) + '</span>';
                }
            });
            return '<button type="button" class="pc" data-po-team="' + esc(team.id) + '"' +
                (team.color ? ' style="--team:' + team.color + '"' : '') + '>' +
                '<span class="pc-top">' + kit.logoImg(team.logo, team.abbr, 'pc-logo') +
                '<span class="pc-id"><span class="pc-name">' + esc(team.name) + '</span>' +
                '<span class="pc-sub">' + esc(team.rec) + (team.seed ? ' &middot; ' + ordinal(team.seed) + ' in the ' + CONFS[team.conf] : '') +
                '</span></span>' +
                '<span class="pc-odds"><b>' + pct(p.playoffs, exact) + '</b><span>to make it</span></span></span>' +
                '<span class="pc-bar" aria-hidden="true"><span style="width:' + Math.max(1, p.playoffs * 100).toFixed(1) + '%"></span></span>' +
                '<span class="pc-next">' + esc(nextLine(m, team)) + '</span>' + extra +
                '<span class="pc-more">See their path</span></button>';
        }

        function hunt(m) {
            var html = '<section class="hunt" aria-labelledby="hunt-h"><h2 class="po-h" id="hunt-h">Still chasing a spot</h2>';
            if (m.chances === 'failed') {
                return html + '<div class="state"><p class="state-title">The odds didn&rsquo;t load</p><p>' + esc(m.why) +
                    '</p><button type="button" data-po-retry>Try again</button></div></section>';
            }
            if (m.chances === 'working') {
                return html + '<div class="count" role="status" aria-label="Working out the odds">' +
                    '<span></span><span></span><span></span></div></section>';
            }
            html += '<div class="hunt-sides">';
            [0, 1].forEach(function (c) {
                var rest = m.teams.filter(function (t) { return t.conf === c && !(t.seed >= 1 && t.seed <= 7); });
                var alive = rest.filter(function (t) { return settled(m, t, 'playoffs') !== 'no'; }).sort(function (a, b) {
                    return m.odds.team[b.i].playoffs - m.odds.team[a.i].playoffs || a.seed - b.seed;
                });
                var out = rest.filter(function (t) { return alive.indexOf(t) < 0; })
                    .sort(function (a, b) { return a.seed - b.seed; });
                html += '<div class="hunt-side"><h3 class="hunt-h">' + CONFS[c] + '</h3>' +
                    (alive.length ? alive.map(function (t) { return huntCard(m, t); }).join('') :
                        '<p class="hunt-none">Nobody else can get in.</p>') +
                    (out.length ? '<p class="hunt-out"><span>Out</span> ' +
                        out.map(function (t) { return esc(t.name); }).join(', ') + '</p>' : '') + '</div>';
            });
            return html + '</div></section>';
        }

        /* ═══════════════════════════════════════════════
           THE PATH

           Close to the end, a chain of questions about how many of
           its games a team wins, best case first. Each yes leads out
           to that case's chance and to the other game that would
           move it most; each no leads down to the next question.

           Further out no one game says much, so the questions become
           the two ways into the playoffs, each with the teams that
           stand in the way, their own division first.
           ═══════════════════════════════════════════════ */

        function verdict(p, exact) {
            if (exact && p > 1 - 1e-9) {
                return { playoffs: 'They’re in', division: 'The division is theirs', top: 'The top seed is theirs' }[goal];
            }
            if (exact && p < 1e-9) {
                return { playoffs: 'They’re out', division: 'No division title', top: 'No top seed' }[goal];
            }
            return p >= 0.995 ? 'That should do it' : p >= 0.75 ? 'In good shape' : p >= 0.4 ? 'Could go either way' :
                p >= 0.1 ? 'They’d need help' : p >= 0.005 ? 'A long shot' : 'That should end it';
        }

        function tone(p) { return p >= 0.75 ? 'is-good' : p >= 0.1 ? 'is-mid' : 'is-bad'; }

        function outcome(o) {
            return '<article class="pp-card pp-out ' + tone(o.tone === undefined ? o.p : o.tone) + '">' +
                (o.kicker ? '<p class="pp-k">' + esc(o.kicker) + '</p>' : '') +
                '<p class="pp-num">' + pct(o.p, o.exact) + '</p>' +
                '<h4 class="pp-h">' + esc(o.title) + '</h4>' +
                (o.text ? '<p class="pp-b">' + esc(o.text) + '</p>' : '') + '</article>';
        }

        /* The other games that would move this case most, best first. */
        function splits(m, team, sw) {
            var exact = m.odds.sim.exact;
            var enough = exact ? 1 : 250;
            var picks = sw.games.filter(function (s) {
                var g = m.odds.games[s.game];
                return g.h !== team.i && g.a !== team.i && s.home !== null && s.away !== null &&
                    s.fewest >= enough && Math.abs(s.home - s.away) >= WORTH_NAMING;
            }).sort(function (a, b) { return Math.abs(b.home - b.away) - Math.abs(a.home - a.away); }).slice(0, 2);
            if (!picks.length) { return ''; }

            return '<div class="pp-split">' + picks.map(function (s) {
                var g = m.odds.games[s.game], home = m.teams[g.h], away = m.teams[g.a];
                var ends = [[home, s.home], [away, s.away]].sort(function (a, b) { return b[1] - a[1]; });
                return '<article class="pp-card pp-watch"><p class="pp-k">Watch in Week ' + g.week + '</p>' +
                    '<h5 class="pp-h">' + esc(away.name + (g.neutral ? ' vs ' : ' at ') + home.name) + '</h5><ul class="pp-ends">' +
                    ends.map(function (e) {
                        return '<li class="' + tone(e[1]) + '"><span>If the ' + esc(e[0].name) + ' win</span><b>' +
                            pct(e[1], exact) + '</b></li>';
                    }).join('') + '</ul></article>';
            }).join('') + '</div>';
        }

        function step(question, yes, extra) {
            return '<li class="pp-step"><article class="pp-card pp-q">' + question + '</article>' +
                '<div class="pp-way"><p class="pp-ans">If yes</p>' + yes + '</div>' + (extra || '') +
                '<p class="pp-ans pp-no">If no</p></li>';
        }

        function lastStep(card, extra) {
            return '<li class="pp-step pp-last">' + card + (extra || '') + '</li>';
        }

        function gameParts(m, team, left, needed) {
            var exact = m.odds.sim.exact;
            return '<p class="pp-rule">' + esc(needed) + '</p><ul class="pp-parts">' + left.map(function (g) {
                var s = ownSwing(m, team, goal, g);
                return '<li class="pp-part"><span class="pp-p-top"><span class="pp-p-wk">Week ' + g.week + '</span>' +
                    '<span class="pp-p-n">' + (g.neutral ? 'vs ' : g.home ? 'vs ' : 'at ') + esc(g.opp.name) + '</span>' +
                    '<span class="pp-p-r">' + (g.live ? '<span class="pp-live">Playing now</span>' : pct(g.win) + ' to win') + '</span></span>' +
                    (s.win !== null && s.lose !== null ?
                        '<span class="pp-p-s">Win and it&rsquo;s <b>' + pct(s.win, exact) + '</b>, lose and it&rsquo;s <b>' +
                        pct(s.lose, exact) + '</b></span>' : '') + '</li>';
            }).join('') + '</ul>';
        }

        function countWord(n) { return WORDS[n] || String(n); }

        function nearPath(m, team, left) {
            var sim = m.odds.sim, exact = sim.exact, t = team.i, n = left.length;

            if (!n) {
                var all = O.swings(sim, t, goal);
                return lastStep(outcome({
                    p: all.chance, exact: exact, title: verdict(all.chance, exact),
                    text: 'Their season is played. Everything left is up to other teams.'
                }), splits(m, team, all));
            }

            /* One case for each number of wins, then neighbors that come to the
               same thing put together: "at least one" beats "two, or one". */
            var wins = O.winsLeft(sim, t, m.odds.games).wins, cases = [];
            for (var w = n; w >= 0; w--) {
                var keep = new Uint8Array(sim.K);
                for (var k = 0; k < sim.K; k++) { keep[k] = wins[k] === w ? 1 : 0; }
                var sw = O.swings(sim, t, goal, keep);
                if (!sw.share) { continue; }
                var kind = sw.chance >= 0.995 ? 'yes' : sw.chance < 0.005 ? 'no' : 'open';
                var last = cases[cases.length - 1];
                if (last && last.kind === kind && kind !== 'open') {
                    last.p = (last.p * last.share + sw.chance * sw.share) / (last.share + sw.share);
                    last.share += sw.share;
                    last.lo = w;
                } else {
                    cases.push({ hi: w, lo: w, p: sw.chance, share: sw.share, kind: kind, sw: sw });
                }
            }

            return cases.map(function (c, i) {
                var first = i === 0, end = i === cases.length - 1;
                var often = 'Chance it goes this way: ' + pct(c.share, exact) + '.';
                var card = outcome({
                    p: c.p, exact: exact, title: verdict(c.p, exact),
                    kicker: end ? (c.hi === n ? 'However their games go' : c.hi === 0 ?
                        (n === 1 ? 'They lose' : n === 2 ? 'They lose both' : 'They lose all ' + countWord(n)) :
                        'They win ' + countWord(c.hi) + ' at most') : '',
                    text: c.share > 0.995 ? '' : often
                });
                var extra = c.kind === 'open' ? splits(m, team, c.sw) : '';
                if (end) { return lastStep(card, extra); }

                var q;
                if (first) {
                    q = n === 1 ? 'Do they beat the ' + left[0].opp.name + '?' :
                        c.lo === n ? (n === 2 ? 'Do they win both?' : 'Do they win all ' + countWord(n) + '?') :
                            'Do they win at least ' + countWord(c.lo) + ' of their last ' + countWord(n) + '?';
                } else {
                    q = 'Do they win at least ' + countWord(c.lo) + '?';
                }
                var body = '<h4 class="pp-h">' + esc(q) + '</h4>';
                if (first) {
                    body += gameParts(m, team, left, n > 1 && c.lo === n ?
                        (n === 2 ? 'Both are needed' : 'All ' + countWord(n) + ' are needed') : n === 1 ? 'Their last game' : 'Their games left');
                }
                return step(body, card, extra);
            }).join('');
        }

        /* ── Further out ── */

        function behind(team, o) {
            var gap = ((o.w - team.w) + (team.l - o.l)) / 2;
            if (!gap) { return 'level with them'; }
            var n = Math.abs(gap), s = (n % 1 ? (n > 1 ? Math.floor(n) : '') + '½' : n) + (n > 1 ? ' games' : ' game');
            return s + (gap > 0 ? ' ahead' : ' behind');
        }

        function meetings(m, team, o) {
            var weeks = m.odds.games.filter(function (g) {
                return g.r === null && ((g.h === team.i && g.a === o.i) || (g.h === o.i && g.a === team.i));
            }).map(function (g) { return g.week; }).sort(function (a, b) { return a - b; });
            if (!weeks.length) { return ''; }
            return weeks.length === 1 ? 'They still meet in Week ' + weeks[0] + '.' :
                'They still meet twice, in Weeks ' + weeks.join(' and ') + '.';
        }

        function rivals(m, team, list, needed) {
            return '<p class="pp-rule">' + esc(needed) + '</p><ul class="pp-parts">' + list.map(function (o) {
                var again = meetings(m, team, o);
                return '<li class="pp-part pp-rival">' + kit.logoImg(o.logo, o.abbr, 'logo-sm') +
                    '<span class="pp-p-n">' + esc(o.name) + '</span><span class="pp-p-r">' + esc(o.rec) + '</span>' +
                    '<span class="pp-p-s">' + esc(behind(team, o).replace(/^./, function (c) { return c.toUpperCase(); })) + '.' +
                    (again ? ' ' + esc(again) : '') + '</span></li>';
            }).join('') + '</ul>';
        }

        function farPath(m, team) {
            var odds = m.odds.team, own = odds[team.i], html = '';
            var bySeed = function (a, b) { return (a.seed || 99) - (b.seed || 99) || b.pct - a.pct; };
            var alive = m.teams.filter(function (o) { return o !== team && o.conf === team.conf && settled(m, o, 'playoffs') !== 'no'; });

            if (goal === 'top') {
                var top = alive.filter(function (o) { return odds[o.i].top >= 0.02; })
                    .sort(function (a, b) { return odds[b.i].top - odds[a.i].top; }).slice(0, 5);
                return step('<h4 class="pp-h">Do they finish ahead of the whole ' + CONFS[team.conf] + '?</h4>' +
                    rivals(m, team, top, 'The teams most in the way'),
                    outcome({ p: own.top, tone: 1, title: 'Top seed, and the only bye', text: 'How often it happens in the replays.' })) +
                    lastStep(outcome({ p: 1 - own.top, tone: 0.3, title: 'They play in the Wild Card round, or miss out' }));
            }

            var division = alive.filter(function (o) { return o.div === team.div; }).sort(bySeed);
            if (settled(m, team, 'division') !== 'no') {
                html += step('<h4 class="pp-h">Do they win the ' + esc(team.divName) + '?</h4>' +
                    rivals(m, team, division, 'They have to finish ahead of ' + (division.length === 1 ? 'them' : 'all ' + countWord(division.length))),
                    outcome({
                        p: own.division, tone: 1,
                        title: goal === 'division' ? 'Division champions' : 'In, as a division winner',
                        text: 'How often it happens in the replays. It brings a top-four seed.'
                    }));
            }
            var wild = Math.max(0, own.playoffs - own.division);
            if (goal === 'division') {
                return html + lastStep(outcome({
                    p: 1 - own.division, tone: 0.3, title: 'A wild card, or nothing',
                    text: 'They still get in as a wild card in ' + pct(wild) + ' of the replays.'
                }));
            }

            /* Seven places, four of them for division winners. The race for the
               other three is with whoever takes them most often. Their own
               division is in the question above already. */
            function takesOne(o) { return odds[o.i].playoffs - odds[o.i].division; }
            var race = alive.filter(function (o) { return o.div !== team.div && takesOne(o) >= 0.03; })
                .sort(function (a, b) { return takesOne(b) - takesOne(a); }).slice(0, 5).sort(bySeed);
            html += step('<h4 class="pp-h">Do they take one of the three wild cards?</h4>' +
                rivals(m, team, race, 'Their main rivals for those spots'),
                outcome({ p: wild, tone: 0.6, title: 'In, as a wild card', text: 'How often it happens in the replays. It brings the 5, 6 or 7 seed.' }));
            return html + lastStep(outcome({ p: 1 - own.playoffs, tone: 0, title: 'They miss the playoffs' }));
        }

        /* ── The way in, in a sentence ── */

        function standfirst(m, team, left) {
            var p = m.odds.team[team.i], exact = m.odds.sim.exact, n = left.length, s = [];
            var wild = Math.max(0, p.playoffs - p.division);
            var leader = m.teams.filter(function (o) { return o.div === team.div; })
                .sort(function (a, b) { return (a.seed || 99) - (b.seed || 99); })[0];

            s.push(n ? (n === 1 ? 'One game left.' : countWord(n).replace(/^./, function (c) { return c.toUpperCase(); }) + ' games left.') :
                'No games left.');
            if (n > NEAR) {
                s.push('Many outcomes are still needed before any one game settles this, so here is who they have to finish ahead of.');
            }
            if (goal === 'playoffs' && n <= NEAR) {
                if (wild < 0.005) {
                    s.push('Winning the ' + team.divName + ' is their only way in' +
                        (leader && leader !== team ? ', and the ' + leader.name + ' lead it at ' + leader.rec + '.' : '.'));
                } else if (settled(m, team, 'division') === 'no' || p.division < 0.005) {
                    s.push('The ' + team.divName + ' is out of reach, so it’s a wild card or nothing.');
                } else {
                    s.push('They can win the ' + team.divName + ' (' + pct(p.division, exact) + ') or take a wild card (' + pct(wild, exact) + ').');
                }
            }
            if (goal === 'division' && leader && leader !== team) {
                s.push('The ' + leader.name + ' lead the ' + team.divName + ' at ' + leader.rec + '.');
            }
            if (goal === 'top') {
                var one = m.sides[team.conf].seeds[1];
                s.push(one && one !== team ? 'The ' + one.name + ' hold the top seed at ' + one.rec + '.' : 'They hold it today, at ' + team.rec + '.');
            }
            return s.join(' ');
        }

        /* ═══════════════════════════════════════════════
           THE OPENED CARD
           ═══════════════════════════════════════════════ */

        var GOAL_NAMES = { playoffs: 'Make the playoffs', division: 'Win the division', top: 'Take the top seed' };

        function goalsOf(m, team) {
            return ['playoffs', 'division', 'top'].map(function (g) {
                var p = m.odds.team[team.i][g], is = settled(m, team, g);
                return { key: g, p: p, is: is, open: !is && p >= 0.005 && p < 0.9995 };
            });
        }

        function finish(m, team) {
            var seed = m.odds.team[team.i].seed, exact = m.odds.sim.exact, bars = [], out = 0, s;
            for (s = 8; s <= 16; s++) { out += seed[s]; }
            for (s = 1; s <= 7; s++) { bars.push(['Seed ' + s, String(s), seed[s]]); }
            bars.push(['Out of the playoffs', 'Out', out]);
            var most = Math.max.apply(null, bars.map(function (b) { return b[2]; }));
            return '<section class="fin" aria-labelledby="fin-h"><h3 class="pp-sec" id="fin-h">Which seed they finish with</h3><ol class="fin-bars">' +
                bars.map(function (b) {
                    /* A dash, since never having come up isn't proof it can't. */
                    var label = b[2] ? pct(b[2], exact) : exact ? '0%' : '–';
                    return '<li class="fin-bar' + (b[1] === 'Out' ? ' is-out' : '') + (b[2] ? '' : ' is-none') + '" title="' + esc(b[0] + ': ' + label) + '">' +
                        '<span class="fin-v">' + label + '</span>' +
                        '<span class="fin-col" aria-hidden="true"><span style="height:' + (100 * b[2] / most).toFixed(1) + '%"></span></span>' +
                        '<span class="fin-n"><span class="sr-only">' + esc(b[0]) + '</span><span aria-hidden="true">' + b[1] + '</span></span></li>';
                }).join('') + '</ol></section>';
        }

        function cardBody(m, team) {
            if (settled(m, team, 'playoffs') === 'no') {
                return '<section class="pp"><h3 class="pp-sec">They&rsquo;re out</h3><p class="pp-lede">The ' + esc(team.name) +
                    ' can no longer make the playoffs this season.</p></section>';
            }
            if (m.chances === 'failed') { return '<p class="pc-wait">' + esc(m.why) + '</p>'; }
            if (m.chances === 'working') {
                return '<div class="count" role="status" aria-label="Working out the odds"><span></span><span></span><span></span></div>';
            }
            var goals = goalsOf(m, team), exact = m.odds.sim.exact, html = '';
            var open = goals.filter(function (g) { return g.open; });
            if (!open.some(function (g) { return g.key === goal; })) { goal = open.length ? open[0].key : null; }

            html += '<div class="goals" role="group" aria-label="Show the path to">' + goals.map(function (g) {
                var name = g.key === 'division' ? 'Win the ' + team.divName : GOAL_NAMES[g.key];
                var value = g.is === 'yes' ? 'Clinched' : g.is === 'no' ? 'Out of reach' : pct(g.p, exact);
                var inner = '<span class="goal-v">' + value + '</span><span class="goal-n">' + esc(name) + '</span>';
                return g.open ? '<button type="button" class="goal" data-goal="' + g.key + '" aria-pressed="' + (g.key === goal) + '">' + inner + '</button>' :
                    '<div class="goal is-set">' + inner + '</div>';
            }).join('') + '</div>';

            if (goal) {
                var left = gamesLeft(m, team);
                html += '<section class="pp" aria-labelledby="pp-h"><h3 class="pp-sec" id="pp-h">' +
                    ({
                        playoffs: 'Their path to the playoffs',
                        division: 'Their path to the ' + esc(team.divName) + ' title',
                        top: 'Their path to the top seed'
                    }[goal]) + '</h3><p class="pp-lede">' + esc(standfirst(m, team, left)) + '</p>' +
                    (left.length > NEAR ? '<ol class="pp-flow is-far">' + farPath(m, team) : '<ol class="pp-flow">' + nearPath(m, team, left)) +
                    '</ol></section>';
            } else {
                html += '<section class="pp"><h3 class="pp-sec">' + (goals[0].p < 0.5 ? 'All but out' : 'Only the seed is left to settle') +
                    '</h3><p class="pp-lede">' + (goals[0].p < 0.5 ?
                    'They aren&rsquo;t out officially, but they get in fewer than one time in 200.' :
                    'Nothing that could still happen is likely to change whether they get in, win the division or take the top seed.') +
                    '</p></section>';
            }

            html += finish(m, team);
            html += '<p class="po-fine">' + (exact ?
                'Worked out on this page by trying every way the last ' + (m.odds.sim.L === 1 ? 'game' : m.odds.sim.L + ' games') + ' can end' :
                'Worked out on this page by replaying the games left ' + m.odds.sim.K.toLocaleString('en-US') + ' times') +
                ', with ESPN&rsquo;s chance for each game and the NFL&rsquo;s own tiebreakers. A game counts once it&rsquo;s final, and ties are left out.</p>';
            return html;
        }

        function fillCard() {
            var team = model.byId[state.cardTeam];
            var held = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.goal : null;
            dialog.querySelector('.th-sub').textContent = team.rec +
                (team.seed ? ' · ' + ordinal(team.seed) + ' in the ' + CONFS[team.conf] : '') + ' · ' + team.divName;
            dialog.querySelector('.po-card-body').innerHTML = cardBody(model, team);
            if (held) {
                var again = dialog.querySelector('[data-goal="' + held + '"]');
                if (again) { again.focus(); }
            }
        }

        function buildDialog() {
            dialog = document.createElement('dialog');
            dialog.className = 'po-card';
            dialog.setAttribute('aria-labelledby', 'po-card-n');
            document.body.appendChild(dialog);

            /* The dialog fills its own box, so a press that lands on the
               element itself can only have been on the blur around it. */
            dialog.addEventListener('mousedown', function (e) { if (e.target === dialog) { closeCard(); } });
            dialog.addEventListener('click', function (e) {
                if (e.target.closest('[data-close]')) { closeCard(); return; }
                var g = e.target.closest('[data-goal]');
                if (g) { goal = g.dataset.goal; fillCard(); }
            });
            /* Escape closes it without asking us. */
            dialog.addEventListener('close', tidyUp);
        }

        function closeCard() {
            if (dialog && dialog.open) { dialog.close(); tidyUp(); }
        }

        /* Safe to run twice, which it is: once on closing, and again when the
           browser gets round to saying so. By then a link may have opened the
           card on another team, or be about to, and that one stays. */
        function tidyUp() {
            if (dialog.open) { return; }
            document.documentElement.classList.remove('has-card');
            if (state.cardTeam !== shown) { return; }
            state.cardTeam = null;
            if (state.view !== 'playoffs') { return; }
            kit.writeHash();
            var back = stage.querySelector('[data-po-team="' + shown + '"]');
            if (back) { back.focus({ preventScroll: true }); }
        }

        function openCard(id, from) {
            var team = model.byId[id];
            /* A link can name a team there isn't. */
            if (!team) { state.cardTeam = null; return; }
            if (!dialog) { buildDialog(); }
            state.cardTeam = shown = id;
            goal = null;
            dialog.style.setProperty('--team', team.color || 'var(--gold)');
            dialog.innerHTML = '<div class="po-card-in"><header class="po-card-head">' +
                kit.logoImg(team.logo, team.abbr, 'th-logo') +
                '<div><h2 class="th-name" id="po-card-n">' + esc(team.full) + '</h2><p class="th-sub"></p></div>' +
                '<button type="button" class="po-card-x" data-close aria-label="Close">&times;</button></header>' +
                '<div class="po-card-body" tabindex="-1"></div></div>';
            dialog.showModal();
            document.documentElement.classList.add('has-card');
            fillCard();
            kit.writeHash();

            /* It grows out of the card that was pressed. */
            if (from && dialog.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
                var a = from.getBoundingClientRect(), b = dialog.getBoundingClientRect();
                dialog.animate([
                    {
                        transform: 'translate(' + (a.left + a.width / 2 - b.left - b.width / 2) + 'px,' +
                            (a.top + a.height / 2 - b.top - b.height / 2) + 'px) scale(' + (a.width / b.width) + ',' + (a.height / b.height) + ')',
                        opacity: 0
                    },
                    { transform: 'none', opacity: 1 }
                ], { duration: 280, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
            }
        }

        /* ═══════════════════════════════════════════════
           PUTTING IT ON THE PAGE
           ═══════════════════════════════════════════════ */

        function paint() {
            var m = model, race = m.phase === 'race', html;
            var held = stage.contains(document.activeElement) ? document.activeElement.dataset : {};

            html = '<div class="po"><header class="po-head"><h2 class="po-title">' +
                (!race ? 'The ' + m.year + ' playoffs' : m.begun ? 'If the season ended today' : 'The road to the playoffs') + '</h2>';
            if (race) {
                html += '<p class="po-lede">' + (m.begun ?
                    'Seven teams a side, in the spots they hold right now. Press any team to see its path.' :
                    'The spots fill in once games have been played.') + '</p>' +
                    (m.begun ? '<ul class="po-key"><li><span class="bk-state is-in">In</span> Clinched a playoff spot</li>' +
                        '<li><span class="bk-state">50%</span> Not clinched yet: their chance of making it</li></ul>' : '');
            } else {
                html += '<p class="po-lede">Press any team to see its season.</p>';
            }
            html += '</header>' + bracket(m) + (race ? hunt(m) : '') + '</div>';

            stage.innerHTML = html;
            stage.setAttribute('aria-busy', 'false');
            /* The watcher draws them straight away, and again at every new size. */
            if (watcher) { watcher.disconnect(); watcher.observe(stage.querySelector('.bk')); } else { drawWires(); }

            stage.querySelectorAll('[data-po-team]').forEach(function (b) {
                b.addEventListener('click', function () {
                    if (race) { openCard(b.dataset.poTeam, b); } else { kit.openTeam(b.dataset.poTeam); }
                });
            });
            var retry = stage.querySelector('[data-po-retry]');
            if (retry) { retry.addEventListener('click', function () { render(true); }); }
            if (held.poTeam) {
                /* In a finished bracket a team can be in four places at once. */
                var again = stage.querySelector('[data-at="' + held.at + '"]') ||
                    stage.querySelector('[data-po-team="' + held.poTeam + '"]');
                if (again) { again.focus({ preventScroll: true }); }
            }
        }

        var watcher = root.ResizeObserver ? new ResizeObserver(function () { drawWires(); }) : null;

        function tooEarly() {
            state.cardTeam = null;
            stage.innerHTML = '<div class="state"><p class="state-title">The bracket starts with 2020</p>' +
                '<p>Before that, six teams a conference got in and two of them had a bye. That bracket isn&rsquo;t drawn here yet.</p>' +
                '<button type="button" data-po-first>Go to 2020</button></div>';
            stage.setAttribute('aria-busy', 'false');
            stage.querySelector('[data-po-first]').addEventListener('click', function () { kit.goToSeason(FIRST_BRACKET); });
            kit.paintSeasonBar();
            kit.writeHash();
            kit.announce('No bracket for the ' + state.year + ' season.');
        }

        /* ── Where the season is ──

           There are three answers as far as this tab goes, and everything on
           it follows from which one it is.

             early   before 2020. A different bracket, so none is drawn.
             race    places still to be won. The bracket is a forecast, and
                     there are cards, odds and paths.
             set     the field is settled. The bracket is the real games, and
                     a team in it leads to its season.

           ESPN leaves the last week of the regular season up for two days
           after it has ended, so its own word for where things are is a
           little late to be the only one asked. The standings have to have
           caught up too, or the bracket would be drawn from the old ones. */
        function phaseOf(board, teams) {
            if (!board) { return 'set'; }
            var type = (board.season && board.season.type) || state.nowType;
            if (type > 2) { return 'set'; }

            var weeks = regularWeeks(board), games = board.events || [];
            var over = type === 2 && board.week && board.week.number === weeks[weeks.length - 1] &&
                games.length > 0 && games.every(function (ev) { return ev.status.type.completed; }) &&
                teams.every(function (t) { return t.w + t.l + t.t >= weeks.length - 1; });
            return over ? 'set' : 'race';
        }

        /* What the page shows, boiled down to a line of text. If two looks come
           to the same line there is nothing to redraw. In the race only a
           kickoff, a final or the standings matter; after it, every score. */
        function gist(board, teams, phase) {
            return ((board && board.events) || []).map(function (ev) {
                var st = ev.status.type, line = ev.id + st.state + st.completed;
                return phase === 'race' ? line : line + st.shortDetail +
                    ev.competitions[0].competitors.map(function (c) { return c.score; });
            }).join() + (phase === 'race' ? teams.map(function (t) { return t.rec + t.seed + t.mark; }).join() : '');
        }

        /* ── Getting the picture ── */

        function load(force) {
            var year = state.year;
            return Promise.all([
                kit.isCurrentSeason() ? kit.getJSON(kit.SITE + '/scoreboard', kit.TTL.scoreboard, force) : null,
                kit.getStandings(force)
            ]).then(function (got) {
                var board = got[0], built = buildTeams(got[1]);
                if (!built.teams.length) { throw new Error('no standings for this season'); }
                var phase = phaseOf(board, built.teams);
                var said = gist(board, built.teams, phase);
                return Promise.all([
                    loadPost(year, board, phase, force), loadColors(phase, force)
                ]).then(function (more) {
                    var m = buildModel(built, more[0], more[1], phase, year);
                    m.board = board;
                    m.gist = said;
                    return m;
                });
            });
        }

        function addOdds(m) {
            if (m.phase !== 'race') { return Promise.resolve(m); }
            return loadOdds(m).then(function (odds) {
                m.odds = odds;
                m.chances = 'ready';
                return m;
            });
        }

        function show(m) {
            model = m;
            paint();
            if (m.phase !== 'race') { closeCard(); state.cardTeam = null; }
            else if (dialog && dialog.open) { fillCard(); }
            else if (state.cardTeam) { openCard(state.cardTeam); }
            kit.writeHash();
        }

        /* The reader has just asked for this: clear the panel, and fill it as
           things arrive, the bracket first and the odds after. */
        function render(force) {
            var current = kit.takeTurn();
            clearTimeout(timer);
            if (state.year < FIRST_BRACKET) { tooEarly(); return; }
            kit.showLoading();

            load(force).then(function (m) {
                if (!current()) { return; }
                show(m);
                kit.paintSeasonBar();
                kit.announce(m.phase === 'race' ? 'Playoff picture, ' + m.year + ' season so far.' :
                    'Playoff bracket, ' + m.year + ' season.');

                return addOdds(m).catch(function (err) {
                    m.chances = 'failed';
                    m.why = 'Could not work out the chances (' + err.message + '). The bracket is still right.';
                }).then(function () {
                    if (!current()) { return; }
                    if (m.phase === 'race') { show(m); }
                    watch();
                });
            }).catch(function (err) {
                if (!current()) { return; }
                kit.showError('Could not load the playoff picture (' + err.message + ').', function () { render(true); });
            });
        }

        /* The page keeping itself up to date. What is on screen stays exactly as
           it is until the whole of its replacement is ready, odds included, and
           if that can't be had it is left alone and tried again next time. */
        function watch() {
            clearTimeout(timer);
            var wait = model.board ? kit.nextLook(model.board.events, REFRESH) : null;
            if (model.board && Date.now() < settling) { wait = REFRESH; }
            if (wait !== null) { timer = setTimeout(look, wait); }
        }

        function look() {
            if (document.hidden) { timer = setTimeout(look, REFRESH); return; }
            var current = kit.takeTurn(), m = model;

            Promise.all([
                kit.getJSON(kit.SITE + '/scoreboard', 0, true),
                m.phase === 'race' ? kit.getStandings(true) : null
            ]).then(function (got) {
                m.board = got[0];
                if (gist(got[0], got[1] && buildTeams(got[1]).teams, m.phase) === m.gist) { return; }

                settling = Date.now() + SETTLE;
                machine = null;
                return load(false).then(addOdds).then(function (next) {
                    if (current()) { show(next); }
                });
            }).catch(function () { /* the next look is the second try */ }).then(function () {
                if (current()) { watch(); }
            });
        }

        return {
            render: render,
            /* The tab is being left, or the page is going somewhere else. */
            leave: function () { clearTimeout(timer); closeCard(); }
        };
    };
})(window);
