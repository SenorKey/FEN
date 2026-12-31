/* ═══════════════════════════════════════════════
   playoffs.js — /my-kings-cadence
   frontendneeded.com

   The Playoff picture tab, in three parts:

     the bracket   seven teams a side, one layer per round. A
                   layer stays a thin strip until a team has
                   reached it, the top seed's bye aside.
     the race      every team that can still get in, a line
                   each, with its chances and its next game.
     the chart     a team opened up: a tree of the results
                   that would clinch it for them or put them out.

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

    /* With more games left than this the chart stops following results and
       says who the team has to finish ahead of instead. */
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
        var cameFrom = null;   /* the button it was opened from */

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

            function finish(runs) {
                var sim = runs[0], odds = {
                    sim: sim, runs: runs, games: games,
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
                return O.runs(slim, games);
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
                return '<div class="bk-slot is-empty"><span class="no bk-seed"></span>' +
                    '<span class="bk-who">To come</span></div>';
            }
            var game = match && match.game;
            /* A postponed game counts as neither, whatever its score says. */
            var started = game && (game.final || game.state === 'in');
            var side = sideIn(game, team);
            var cls = 'bk-slot', right = '', say = '';
            /* A filled number is a place already won, here as in the standings. */
            var isIn = m.phase !== 'race' || settled(m, team, 'playoffs') === 'yes';
            /* Once games are played it follows the winners instead. */
            var filled = match && match.winner ? match.winner === team : isIn;

            if (started && side) {
                if (match.winner) { cls += match.winner === team ? ' won' : ' lost'; }
                right = '<span class="bk-score">' + esc(side.score) + '</span>';
                say = ', ' + side.score + ' points';
            } else if (m.phase === 'race') {
                if (isIn) {
                    right = '<span class="bk-state is-in">In</span>';
                    say = ', clinched a playoff spot';
                } else {
                    var p = oddsOf(m, team, 'playoffs');
                    right = '<span class="bk-state">' + (p === null ? '&hellip;' : pct(p, m.odds.sim.exact)) + '</span>';
                    say = p === null ? '' : ', ' + pct(p, m.odds.sim.exact) + ' to make the playoffs';
                }
            }

            return '<button type="button" class="' + cls + '" data-po-team="' + esc(team.id) + '"' +
                ' data-at="' + round + '-' + esc(team.id) + '"' +
                ' aria-label="' + esc(team.seed + ' seed, ' + team.full + ', ' + team.rec + say) + '">' +
                '<span class="no bk-seed' + (filled ? ' is-in' : '') + '">' + team.seed + '</span>' +
                kit.logoImg(team.logo, team.abbr, 'logo') +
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
            var html = '<section class="block bk-side bk-side-' + CONFS[c].toLowerCase() + (c ? ' is-blue' : ' is-red') + '" aria-labelledby="bk-' + c + '">' +
                '<h3 class="bar bk-conf" id="bk-' + c + '"><b>' + CONFS[c] + '</b></h3><div class="bk-rounds">';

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
           THE RACE

           Under the bracket, every team that can still get in, in
           order, with a line drawn under the last spot.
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

        /* One line a team: what it could still win, who it plays next, and where
           a win or a loss would leave it. Each chance that is still open is a
           button to the chart behind it, and the rest of the line opens the
           first of them. */
        var CHASE = { playoffs: 'to make the playoffs', division: 'to win the division', top: 'to take the top seed' };

        function raceRow(m, team) {
            var exact = m.odds.sim.exact, next = gamesLeft(m, team)[0], cells = {};
            var goals = goalsOf(m, team), first = goals[0], isIn = first.is === 'yes';
            var s = next && !isIn ? ownSwing(m, team, 'playoffs', next) : { win: null, lose: null };

            goals.forEach(function (g) {
                var cls = g.key === 'playoffs' ? 'rb-make' : 'rb-opt';
                var bar = g.key === 'playoffs' ? '<i style="width:' + (isIn ? 100 : Math.max(2, g.p * 100)).toFixed(0) + '%"></i>' : '';
                cells[g.key] = g.open ?
                    '<button type="button" class="' + cls + '" data-po-team="' + esc(team.id) + '" data-po-goal="' + g.key + '" data-short="' + { playoffs: '', division: 'Div', top: 'Top' }[g.key] + '" aria-label="' +
                    esc(team.name + ', ' + pct(g.p, exact) + ' ' + CHASE[g.key] + '. Flow chart') + '"><b>' + pct(g.p, exact) + '</b>' + bar + '</button>' :
                    '<span class="' + cls + '"><b>' + (g.is === 'yes' ? (g.key === 'playoffs' ? 'In' : 'Won') : g.p > 0 && g.is !== 'no' ? pct(g.p, exact) : '–') + '</b>' + bar + '</span>';
            });
            function swing(v) { return v === null ? '' : pct(v, exact); }

            return '<li class="rb" data-row="' + esc(team.id) + '"><span class="no' + (isIn ? ' is-in' : '') + '">' + (team.seed || '') + '</span>' +
                '<button type="button" class="rb-team" data-po-team="' + esc(team.id) + '" aria-label="' +
                esc(team.full + ', ' + team.rec + (team.seed ? ', ' + ordinal(team.seed) + ' in the ' + CONFS[team.conf] : '') + '. ' +
                    (isIn ? 'Clinched a playoff spot.' : pct(first.p, exact) + ' to make the playoffs.') + ' ' + nextLine(m, team)) + '">' +
                kit.logoImg(team.logo, team.abbr, 'logo') + '<b>' + esc(team.name) + '</b><span class="rec">' + esc(team.rec) + '</span></button>' +
                cells.playoffs + cells.division + cells.top +
                '<span class="rb-next" data-rec="' + esc(team.rec) + '">' + (next ? next.live ? 'playing now' : (next.home || next.neutral ? 'vs ' : 'at ') +
                    '<span class="rb-long">' + esc(next.opp.name) + '</span><span class="rb-short">' + esc(next.opp.abbr) + '</span>' : 'done') + '</span>' +
                '<span class="rb-if">' + swing(s.win) + '</span><span class="rb-if is-loss">' + swing(s.lose) + '</span></li>';
        }

        function race(m) {
            var html = '<section class="race" aria-labelledby="race-h"><h3 class="sr-only" id="race-h">The race for the spots</h3>';
            if (m.chances === 'failed') {
                return html + '<div class="state"><p class="state-title">The odds didn&rsquo;t load</p><p>' + esc(m.why) +
                    '</p><button type="button" data-po-retry>Try again</button></div></section>';
            }
            if (m.chances === 'working') {
                return html + '<div class="count" role="status" aria-label="Working out the odds">' +
                    '<span></span><span></span><span></span></div></section>';
            }
            html += '<div class="race-sides">';
            [0, 1].forEach(function (c) {
                var all = m.teams.filter(function (t) { return t.conf === c; }).sort(function (a, b) {
                    return (a.seed || 99) - (b.seed || 99) || m.odds.team[b.i].playoffs - m.odds.team[a.i].playoffs;
                });
                var alive = all.filter(function (t) { return settled(m, t, 'playoffs') !== 'no'; });
                var out = all.filter(function (t) { return alive.indexOf(t) < 0; });
                var held = alive.filter(function (t) { return t.seed >= 1 && t.seed <= 7; });
                var chasing = alive.filter(function (t) { return held.indexOf(t) < 0; });
                var row = function (t) { return raceRow(m, t); };

                html += '<div class="block ' + (c ? 'is-blue' : 'is-red') + '"><h4 class="bar"><b>' + CONFS[c] + ' race</b><span>Press a chance for its flow chart</span></h4>' +
                    '<p class="rb rb-head" aria-hidden="true"><span></span><span class="rb-team">Team</span><span class="rb-make">Make it</span>' +
                    '<span class="rb-opt">Division</span><span class="rb-opt">Top seed</span><span class="rb-next">Next game</span>' +
                    '<span class="rb-if">Win</span><span class="rb-if">Lose</span></p>' +
                    (held.length ? '<ol class="race-rows">' + held.map(row).join('') + '</ol><p class="playoff-line"><span>Playoff line</span></p>' : '') +
                    (chasing.length ? '<ol class="race-rows">' + chasing.map(row).join('') + '</ol>' : '<p class="race-out">Nobody below the line can still get in.</p>') +
                    (out.length ? '<p class="race-out"><b>Out:</b> ' + out.map(function (t) { return esc(t.name); }).join(', ') + '</p>' : '') + '</div>';
            });
            return html + '</div></section>';
        }

        /* ═══════════════════════════════════════════════
           THE FLOW CHART

           A tree, top to bottom: a win goes left, a loss goes right,
           and every branch ends on a card that says what came of it.
           The odds engine works out the branches (O.tree). Here they
           are turned into boxes, and drawn.

           A box is { box, ways }, and a way out of it is { say, good,
           to }. A card at the end is just { box }.

           With more games left than NEAR no one result says much, so
           the forks are the two ways into the playoffs instead, each
           with the teams that stand in the way.
           ═══════════════════════════════════════════════ */

        /* Every card with a chance still in it carries that chance in the same
           place, cut off in its top right corner. */
        function corner(now) { return now ? '<strong class="ft-now">' + now + '</strong>' : ''; }

        function endBox(kind, title, text, share, exact, now) {
            return '<div class="ft-end is-' + kind + '">' + corner(now) + '<b>' + esc(title) + '</b>' + (text ? '<span>' + esc(text) + '</span>' : '') +
                (share === null ? '' : '<i>' + pct(share, exact) + ' likely</i>') + '</div>';
        }

        function prizeName(team, how) {
            return goal === 'top' ? 'Top seed' : goal === 'division' || how === 'division' ? team.divName :
                how === 'wild' ? 'Wild card' : 'Playoff spot';
        }

        function lossName(team) {
            return { playoffs: 'Out of the playoffs', division: 'Out of the ' + team.divName + ' race', top: 'No top seed' }[goal];
        }

        function endCard(m, team, n) {
            var exact = m.odds.sim.exact;
            if (n.end === 'in') { return endBox('in', 'Clinched', prizeName(team, n.how), n.share, exact); }
            if (n.end === 'out') { return endBox('out', 'Eliminated', lossName(team), n.share, exact); }
            var now = pct(n.chance, exact);
            if (n.chance >= 0.995) { return endBox('nearly-in', 'All but clinched', prizeName(team, ''), n.share, exact, now); }
            if (n.chance < 0.005) { return endBox('nearly-out', 'All but eliminated', '', n.share, exact, now); }
            return endBox('open', 'Still alive', '', n.share, exact, now);
        }

        function countWord(n) { return WORDS[n] || String(n); }

        function winsSay(w, n) {
            if (w.hi === w.lo) { return w.hi === n ? 'Win all ' + n : w.hi ? 'Win ' + w.hi : 'Lose all ' + n; }
            return w.hi === n ? 'Win ' + w.lo + ' or more' : w.lo === 0 ? 'Win ' + w.hi + ' at most' : 'Win ' + w.lo + ' or ' + w.hi;
        }

        function gameBox(kind, when, now, title, sub) {
            return '<div class="ft-game' + (kind ? ' is-' + kind : '') + '">' + corner(now) + '<p class="ft-k">' + when + '</p>' +
                '<p class="ft-t">' + title + '</p>' + (sub || '') + '</div>';
        }

        function oddsLine(p, what) { return '<p class="ft-s"><span class="ft-line"><span class="ft-odds">' + pct(p) + '</span> ' + what + '</span></p>'; }

        /* The first box says what the figures are, by pen, so that none of the
           others has to. */
        function withNotes(team, first) {
            var stage = 'Chance at this stage to ' + { playoffs: 'clinch a playoff spot', division: 'win the ' + team.divName, top: 'clinch the top seed' }[goal];
            var game = !/ft-odds/.test(first.box) ? '' : /ft-list/.test(first.box) ? 'Chance to win each game' :
                /is-help/.test(first.box) ? 'Chance of that result' : 'Chance to win this game';
            first.box = first.box.replace(/<\/div>$/, '<span class="ft-note is-stage">' + esc(stage) + '</span>' +
                (game ? '<span class="ft-note is-game">' + game + '</span>' : '') + '</div>');
            return first;
        }

        function boxOf(m, team, n) {
            var f = n.fork, exact = m.odds.sim.exact, now = pct(n.chance, exact);
            if (!f) { return { box: endCard(m, team, n) }; }

            if (f.count) {
                return {
                    box: gameBox('', 'Their last ' + f.count + ' games', now, 'How many do they win?',
                        '<ul class="ft-list">' + gamesLeft(m, team).map(function (g, i, all) {
                            return '<li><span>' + (g.home || g.neutral ? 'vs ' : 'at ') + esc(g.opp.name) + '</span><b' + (i < all.length - 1 ? '' : ' class="ft-odds"') + '>' + pct(g.win) + '</b></li>';
                        }).join('') + '</ul>'),
                    ways: f.ways.map(function (w) {
                        return { say: winsSay(w, f.count), good: w.to.end ? w.to.end === 'in' : w.to.chance >= n.chance, own: true, to: boxOf(m, team, w.to) };
                    })
                };
            }

            var g = m.odds.games[f.game], home = m.teams[g.h], away = m.teams[g.a];
            if (f.own) {
                var isHome = home === team, opp = isHome ? away : home;
                return {
                    box: gameBox('', 'Week ' + g.week, now, (isHome || g.neutral ? 'vs ' : 'at ') + esc(opp.name),
                        g.live ? '<p class="ft-s">Playing now</p>' : oddsLine(isHome ? g.p : 1 - g.p, 'to win')),
                    ways: f.ways.map(function (w, i) { return { say: i ? 'Lose' : 'Win', good: !i, own: true, to: boxOf(m, team, w.to) }; })
                };
            }
            var best = m.teams[f.ways[0].win];
            return {
                box: gameBox('help', 'Week ' + g.week, now, esc(away.name) + (g.neutral ? ' vs ' : ' at ') + esc(home.name),
                    g.live ? '<p class="ft-s">Playing now</p>' : oddsLine(best === home ? g.p : 1 - g.p, esc(best.name) + ' win')),
                ways: f.ways.map(function (w, i) { return { say: m.teams[w.win].name + ' win', good: !i, own: false, to: boxOf(m, team, w.to) }; })
            };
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
            return '<p class="ft-s">' + esc(needed) + '</p><ul class="ft-rivals">' + list.map(function (o) {
                var again = meetings(m, team, o);
                return '<li>' + kit.logoImg(o.logo, o.abbr, 'logo') +
                    '<b>' + esc(o.name) + '</b><span>' + esc(o.rec) + '</span>' +
                    '<i>' + esc(behind(team, o).replace(/^./, function (c) { return c.toUpperCase(); })) + '.' +
                    (again ? ' ' + esc(again) : '') + '</i></li>';
            }).join('') + '</ul>';
        }

        function farTree(m, team) {
            var odds = m.odds.team, own = odds[team.i], exact = m.odds.sim.exact;
            var bySeed = function (a, b) { return (a.seed || 99) - (b.seed || 99) || b.pct - a.pct; };
            var alive = m.teams.filter(function (o) { return o !== team && o.conf === team.conf && settled(m, o, 'playoffs') !== 'no'; });
            function ask(when, now, title, body, yes, no) {
                return {
                    box: gameBox('wide', when, pct(now, exact), title, body),
                    ways: [{ say: 'Yes', good: true, own: true, to: yes }, { say: 'No', good: false, own: true, to: no }]
                };
            }
            function end(kind, title, text, share) { return { box: endBox(kind, title, text, share, exact) }; }

            if (goal === 'top') {
                var top = alive.filter(function (o) { return odds[o.i].top >= 0.02; })
                    .sort(function (a, b) { return odds[b.i].top - odds[a.i].top; }).slice(0, 5);
                return ask('The top seed', own.top, 'Do they finish ahead of the whole ' + CONFS[team.conf] + '?',
                    rivals(m, team, top, 'The teams most in the way'),
                    end('in', 'Clinched', 'Top seed', own.top), end('out', 'Eliminated', 'No top seed', 1 - own.top));
            }

            var division = alive.filter(function (o) { return o.div === team.div; }).sort(bySeed);
            var canWin = settled(m, team, 'division') !== 'no' && own.division > 0;
            function askDivision(no) {
                return ask('The division', goal === 'division' ? own.division : own.playoffs, 'Do they win the ' + esc(team.divName) + '?',
                    rivals(m, team, division, 'They have to finish ahead of ' + (division.length === 1 ? 'them' : 'all ' + countWord(division.length))),
                    end('in', 'Clinched', team.divName, own.division), no);
            }
            if (goal === 'division') { return askDivision(end('out', 'Eliminated', lossName(team), 1 - own.division)); }

            /* Seven places, four of them for division winners. The race for the
               other three is with whoever takes them most often. Their own
               division is in the question above already. */
            function takesOne(o) { return odds[o.i].playoffs - odds[o.i].division; }
            var wild = Math.max(0, own.playoffs - own.division);
            var race = alive.filter(function (o) { return o.div !== team.div && takesOne(o) >= 0.03; })
                .sort(function (a, b) { return takesOne(b) - takesOne(a); }).slice(0, 5).sort(bySeed);
            var askWild = ask('The wild card', own.division < 1 ? wild / (1 - own.division) : wild, 'Do they take one of the three wild cards?',
                rivals(m, team, race, 'Their main rivals for those spots'),
                end('in', 'Clinched', 'Wild card', wild), end('out', 'Eliminated', lossName(team), 1 - own.playoffs));
            return canWin ? askDivision(askWild) : askWild;
        }

        /* ── Drawing it ── */

        function branch(b, way) {
            return '<li class="' + (way ? (way.good ? 'is-good' : 'is-bad') + (way.own ? ' is-own' : '') : 'is-plain') + '">' +
                (way ? '<span class="ft-say">' + esc(way.say) + '</span>' : '') + b.box +
                (b.ways ? '<ol>' + b.ways.map(function (w) { return branch(w.to, w); }).join('') + '</ol>' : '') + '</li>';
        }

        function flowChart(m, team, endings) {
            var root = gamesLeft(m, team).length > NEAR ? farTree(m, team) :
                boxOf(m, team, O.tree(m.odds.runs, team.i, goal, m.odds.games, endings));
            return '<svg class="ft-wires" aria-hidden="true" focusable="false"></svg><ol class="ft-tree"><li class="is-start">' +
                '<div class="ft-start">' + kit.logoImg(team.logo, team.abbr, 'logo') + '<p><b>' + esc(team.name) + ' today</b><span>' + esc(team.rec) + ', ' +
                pct(oddsOf(m, team, goal), m.odds.sim.exact) + ' ' + CHASE[goal] + '</span></p></div><ol>' + branch(root.ways ? withNotes(team, root) : root, null) + '</ol></li></ol>';
        }

        /* As many endings as there is room for: a smaller window gets a tree
           that stops a little sooner, down to the point where it would stop
           being much of a tree. */
        function drawChart(m, team) {
            var ft = dialog.querySelector('.ft');
            if (!ft) { return; }
            var narrow = ft.clientWidth < 700;
            for (var n = 10; n >= 6; n--) {
                ft.innerHTML = flowChart(m, team, n);
                if (layTree() || narrow) { return; }
            }
        }

        /* Side by side where the whole tree fits, drawn tighter if that is what it
           takes, and otherwise one branch under another, set in a step at a time. The lines are only drawn for the
           first, from box to box, so that a fork parts right under its box
           however lopsided the branches are. The second has its lines in CSS. */
        function layTree() {
            var ft = dialog && dialog.querySelector('.ft');
            var tree = ft && ft.querySelector('.ft-tree');
            if (!tree) { return false; }
            var svg = ft.querySelector('.ft-wires'), d = '';
            function fits() { return tree.scrollWidth <= ft.clientWidth + 1; }
            svg.innerHTML = '';
            ft.classList.remove('is-stacked', 'is-tight');
            if (!fits()) { ft.classList.add('is-tight'); }
            var stacked = !fits();
            if (stacked) { ft.classList.replace('is-tight', 'is-stacked'); }

            /* Where a box is in the tree, from its place in the layout and not on
               the screen: the card may still be growing out of its button. */
            function spot(el) {
                var x = 0, y = 0;
                for (var up = el; up && up !== ft; up = up.offsetParent) {
                    x += up.offsetLeft + (up === el ? 0 : up.clientLeft);
                    y += up.offsetTop + (up === el ? 0 : up.clientTop);
                }
                return {
                    x: Math.round(x + el.offsetWidth / 2), y: y + el.offsetHeight / 2,
                    left: x, right: x + el.offsetWidth, top: y, bottom: y + el.offsetHeight
                };
            }

            /* The pen: from each note on the first box to what it is about. */
            function pen(name, target) {
                var note = ft.querySelector('.ft-note.' + name), el = ft.querySelector(target);
                /* Under a list the note stands right below the figures, and needs none. */
                if (!note || !el || getComputedStyle(note).position === 'static') { return ''; }
                var a = spot(note), b = spot(el), path, x, y;
                if (name === 'is-game') {
                    /* From whichever side the note is on. */
                    var way = a.x < b.x ? 1 : -1;
                    x = way < 0 ? b.right + 5 : b.left - 5; y = b.y;
                    path = 'M' + (way < 0 ? a.left - 5 : a.right + 5) + ' ' + a.y + 'Q' + (x - 24 * way) + ' ' + (y + 7) + ' ' + x + ' ' + y +
                        'M' + (x - 9 * way) + ' ' + (y - 6) + 'L' + x + ' ' + y + 'L' + (x - 8 * way) + ' ' + (y + 8);
                } else if (stacked) {
                    x = b.x; y = b.top - 6;
                    path = 'M' + (a.right + 5) + ' ' + a.y + 'Q' + x + ' ' + (a.y - 2) + ' ' + x + ' ' + y +
                        'M' + (x - 7) + ' ' + (y - 9) + 'L' + x + ' ' + y + 'L' + (x + 6) + ' ' + (y - 10);
                } else {
                    x = b.right + 7; y = b.y;
                    path = 'M' + (a.left - 5) + ' ' + (a.top + 12) + 'Q' + (x + 18) + ' ' + (y - 9) + ' ' + x + ' ' + y +
                        'M' + (x + 10) + ' ' + (y - 8) + 'L' + x + ' ' + y + 'L' + (x + 10) + ' ' + (y + 5);
                }
                return '<path class="ft-pen" d="' + path + '"/>';
            }
            var first = '.is-plain > .ft-game ', notes = pen('is-stage', first + '.ft-now') + pen('is-game', first + (stacked ? '.ft-line' : '.ft-odds'));
            if (stacked) { svg.innerHTML = notes; return false; }
            ft.querySelectorAll('li.is-good, li.is-bad, li.is-plain').forEach(function (li) {
                var up = li.parentNode.parentNode, say = li.querySelector(':scope > .ft-say');
                var from = spot(up.querySelector(':scope > div')), box = spot(li.querySelector(':scope > div'));
                var to = say ? spot(say) : box, turn = from.bottom + 14;
                var color = li.classList.contains('is-good') ? 'good' : li.classList.contains('is-bad') ? 'bad' : 'plain';
                d += '<path class="is-' + color + '" d="M' + from.x + ' ' + from.bottom + 'V' + turn + 'H' + to.x + 'V' + (say ? to.top : box.top - 8) + '"/>' +
                    (say ? '<path class="is-' + color + '" d="M' + to.x + ' ' + to.bottom + 'V' + (box.top - 8) + '"/>' : '') +
                    '<path class="ft-head is-' + color + '" d="M' + (box.x - 7) + ' ' + (box.top - 11) + 'h14l-7 11z"/>';
            });
            svg.innerHTML = d + notes;
            return true;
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
                /* Open as long as it has gone both ways in the replays, however
                   rarely, so every team with a chance has its chart. */
                return { key: g, p: p, is: is, open: !is && p > 1e-9 && p < 1 - 1e-9 };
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
                var value = g.is === 'yes' ? 'Clinched' : g.is === 'no' ? 'Out of reach' :
                    g.open ? pct(g.p, exact) : g.p > 0.5 ? 'All but in' : 'All but out';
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
                    '<div class="ft"></div></section>';
            } else {
                html += '<section class="pp"><h3 class="pp-sec">' + (goals[0].p < 0.5 ? 'All but out' : 'Only the seed is left to settle') +
                    '</h3><p class="pp-lede">' + (goals[0].p < 0.5 ?
                    'They aren&rsquo;t out officially, but it never came up in the replays.' :
                    'Nothing that could still happen is likely to change whether they get in, win the division or take the top seed.') +
                    '</p></section>';
            }

            html += finish(m, team);
            html += '<p class="po-fine">' + (exact ?
                'Worked out on this page by trying every way the last ' + (m.odds.sim.L === 1 ? 'game' : m.odds.sim.L + ' games') + ' can end' :
                'Worked out on this page by replaying the games left ' + m.odds.sim.K.toLocaleString('en-US') + ' times') +
                ', with ESPN&rsquo;s chance for each game and the NFL&rsquo;s own tiebreakers. ' + (exact ? '' : 'A card says clinched or eliminated when every replay that goes that way agrees, ' +
                'along with 60,000 more that flip a coin for each game to catch the upsets, so only a freak tiebreaker could prove it wrong. ') + 'A game counts once it&rsquo;s final, and ties are left out.</p>';
            return html;
        }

        function fillCard() {
            var team = model.byId[state.cardTeam];
            var held = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.goal : null;
            dialog.querySelector('.th-sub').textContent = team.rec +
                (team.seed ? ' · ' + ordinal(team.seed) + ' in the ' + CONFS[team.conf] : '') + ' · ' + team.divName;
            dialog.querySelector('.po-card-body').innerHTML = cardBody(model, team);
            drawChart(model, team);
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
            if (root.ResizeObserver) { new ResizeObserver(layTree).observe(dialog); }
            /* Boxes and arrows are placed by how wide the words came out, so place
               them again once the fonts are in. The pen's font is asked for by
               name: nothing uses it until there is a note to write, so it isn't
               among the ones being waited for. */
            if (document.fonts && document.fonts.load) {
                document.fonts.ready.then(layTree);
                document.fonts.load('700 16px "Shantell Sans"').then(layTree, function () { /* the stand-in font stays, and it was measured */ });
            }
            /* Escape closes it without asking us. */
            dialog.addEventListener('close', tidyUp);
        }

        /* The same button again after a redraw. A team has several: one in each
           round it has reached, its name in the race, and its chances there. */
        function buttonFor(d) {
            if (!d || !d.poTeam) { return null; }
            var those = stage.querySelectorAll('button[data-po-team="' + d.poTeam + '"]');
            return Array.prototype.filter.call(those, function (b) {
                return b.dataset.at === d.at && b.dataset.poGoal === d.poGoal;
            })[0] || those[0] || null;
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
            var back = buttonFor(cameFrom) || stage.querySelector('[data-po-team="' + shown + '"]');
            if (back) { back.focus({ preventScroll: true }); }
        }

        function openCard(id, from, want) {
            var team = model.byId[id];
            /* A link can name a team there isn't. */
            if (!team) { state.cardTeam = null; return; }
            if (!dialog) { buildDialog(); }
            state.cardTeam = shown = id;
            goal = want || null;
            cameFrom = from && from.dataset.poTeam ? from.dataset : null;
            dialog.style.setProperty('--team', team.color || 'var(--ink)');
            dialog.style.setProperty('--team-ink', kit.inkOn(team.color));
            dialog.innerHTML = '<div class="po-card-in"><header class="po-card-head">' +
                kit.logoImg(team.logo, team.abbr, 'club-logo') +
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
            var m = model, racing = m.phase === 'race', html;
            var held = stage.contains(document.activeElement) ? document.activeElement.dataset : {};

            if (racing) {
                kit.setSlug(m.begun ? 'If it ended today' : 'The road there', m.begun ? 'seven teams a side' : 'the spots fill in as games are played');
            } else {
                kit.setSlug(m.year + ' playoffs', m.sb.winner ? 'won by the ' + m.sb.winner.name : 'the field is set');
            }

            html = '<div class="po"><p class="note">' + (!racing ? 'Press any team to see its season.' : !m.begun ?
                'The spots fill in once games have been played.' :
                'The seven spots a side as they stand today. <span class="no is-in" aria-hidden="true">1</span> ' +
                'Filled in means clinched, and a percentage is their chance of it. Press any team, or any chance below, for its flow chart.') + '</p>' +
                bracket(m) + (racing ? race(m) : '') + '</div>';

            stage.innerHTML = html;
            stage.setAttribute('aria-busy', 'false');
            /* The watcher draws them straight away, and again at every new size. */
            if (watcher) { watcher.disconnect(); watcher.observe(stage.querySelector('.bk')); } else { drawWires(); }

            stage.querySelectorAll('[data-po-team]').forEach(function (b) {
                b.addEventListener('click', function () {
                    if (racing) { openCard(b.dataset.poTeam, b, b.dataset.poGoal); } else { kit.openTeam(b.dataset.poTeam); }
                });
            });
            stage.querySelectorAll('[data-row]').forEach(function (row) {
                row.addEventListener('click', function (e) {
                    if (!e.target.closest('button')) { openCard(row.dataset.row, row.querySelector('.rb-team')); }
                });
            });
            var retry = stage.querySelector('[data-po-retry]');
            if (retry) { retry.addEventListener('click', function () { render(true); }); }
            var again = buttonFor(held);
            if (again) { again.focus({ preventScroll: true }); }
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
                     there is a race, odds and paths.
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
            kit.setSlug('Playoff picture', state.year + ' season');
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
