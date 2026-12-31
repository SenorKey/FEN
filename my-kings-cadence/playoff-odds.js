/* ═══════════════════════════════════════════════
   playoff-odds.js — /my-kings-cadence
   frontendneeded.com

   The arithmetic behind the Playoff picture tab. It plays out
   the rest of the regular season many times over, seeds both
   conferences each time under the NFL's own tiebreakers, and
   keeps every result so the page can ask "and what if they win
   this one?" afterwards.

   ESPN publishes each team's odds but not how those odds move
   with any one result, which is the whole of what the playoff
   path shows. So the numbers are worked out here instead, from
   ESPN's chance for each single game.

   The same file is loaded twice: by the page, for the questions
   it asks of a finished run, and by the page's worker, which
   does the running so that the tab never stutters. Nothing in
   here touches the document or the network.

   A game's result is 2 for a home win, 1 for a tie and 0 for an
   away win, so that two of them add up to a record in half-wins
   without leaving whole numbers.
   ═══════════════════════════════════════════════ */

(function (root) {
    'use strict';

    var RUNS = 20000;

    /* With this few games left there are few enough ways for the season to
       end that each one can be tried once and weighted by its chance. The
       answer is then exact, and "they're in" can be said outright. Sixteen
       is a full Week 18. */
    var EXACT_MAX = 16;

    var HOME = 2, TIE = 1, AWAY = 0;

    /* How far one game's margin strays from what was expected, in points,
       and what playing at home is worth. Both were fitted to ESPN's own
       game chances for December 2026, which these two numbers and ESPN's
       power index reproduce to within a point and a half. */
    var GAME_SPREAD = 10.5;
    var HOME_EDGE = 1.3;

    /* The normal curve, and the way back from a chance to the margin
       that gives it. */
    function curve(x) {
        var t = 1 / (1 + 0.2316419 * Math.abs(x));
        var tail = 0.3989423 * Math.exp(-x * x / 2) * t *
            (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
        return x > 0 ? 1 - tail : tail;
    }

    function uncurve(p) {
        var lo = -6, hi = 6;
        for (var i = 0; i < 40; i++) {
            var mid = (lo + hi) / 2;
            if (curve(mid) < p) { lo = mid; } else { hi = mid; }
        }
        return lo;
    }

    /* A single game's chance from two teams' power indexes, for the times
       ESPN has not put a number on the game itself. */
    function chance(homeIndex, awayIndex, neutral) {
        return curve((homeIndex - awayIndex + (neutral ? 0 : HOME_EDGE)) / GAME_SPREAD);
    }

    /* In September nobody knows how good a team is, and playing out the
       year as though today's chances were certain makes the odds far too
       sure of themselves. So each run also draws how wrong the league is
       about every team, in points: three early on, nothing by mid
       December. Checked against ESPN's archived odds for 2024 to 2026,
       this takes up to a third off the gap in the first two months. */
    function doubt(open) {
        return Math.max(0, Math.min(3, 3 * (open - 64) / 126));
    }

    /* ═══════════════════════════════════════════════
       SEEDING

       teams  [{ conf: 0|1, div: 0..7 }], 32 of them. The tiebreakers
              hold sets of teams as bits in one 32-bit number.
       games  [{ h, a }], indexes into teams, each one either played
              or about to be given a result

       Returns a function that takes a result for every game and
       fills in a conference rank, 1 to 16, for every team: division
       winners first, then everyone else.
       ═══════════════════════════════════════════════ */

    function makeSeeder(teams, games) {
        var n = teams.length;
        var gameOf = [], oppOf = [], homeOf = [], met = [];
        var t, i;

        for (t = 0; t < n; t++) { gameOf.push([]); oppOf.push([]); homeOf.push([]); met.push(0); }
        for (i = 0; i < games.length; i++) {
            var g = games[i];
            gameOf[g.h].push(i); oppOf[g.h].push(g.a); homeOf[g.h].push(true); met[g.h] |= (1 << g.a);
            gameOf[g.a].push(i); oppOf[g.a].push(g.h); homeOf[g.a].push(false); met[g.a] |= (1 << g.h);
        }

        var divMask = [0, 0, 0, 0, 0, 0, 0, 0], confMask = [0, 0], divTeams = [];
        for (i = 0; i < 8; i++) { divTeams.push([]); }
        for (t = 0; t < n; t++) {
            divMask[teams[t].div] |= (1 << t);
            confMask[teams[t].conf] |= (1 << t);
            divTeams[teams[t].div].push(t);
        }

        /* Half-wins and games for the season being ranked. */
        var W = new Int32Array(n), N = new Int32Array(n), pct = new Float64Array(n);
        var res = null;
        var rw = 0, rn = 0;

        /* A team's record against the teams in a set, left in rw and rn. */
        function against(t, mask) {
            var gs = gameOf[t], os = oppOf[t], hs = homeOf[t];
            rw = 0; rn = 0;
            for (var k = 0; k < gs.length; k++) {
                if ((mask >>> os[k]) & 1) {
                    rw += hs[k] ? res[gs[k]] : 2 - res[gs[k]];
                    rn++;
                }
            }
        }

        function pctAgainst(t, mask) {
            against(t, mask);
            return rn ? rw / rn : 0;
        }

        function maskOf(set) {
            var m = 0;
            for (var k = 0; k < set.length; k++) { m |= (1 << set[k]); }
            return m;
        }

        /* Strength of victory counts the teams they beat, strength of
           schedule everyone they played. */
        function strength(t, beatenOnly) {
            var gs = gameOf[t], os = oppOf[t], hs = homeOf[t], w = 0, g = 0;
            for (var k = 0; k < gs.length; k++) {
                if (beatenOnly && (hs[k] ? res[gs[k]] : 2 - res[gs[k]]) !== 2) { continue; }
                w += W[os[k]]; g += N[os[k]];
            }
            return g ? w / g : 0;
        }

        /* Each step gives every tied team a number to be ranked on, or
           null where the step does not apply to this set of teams. */
        function headToHead(set) {
            var m = maskOf(set);
            return set.map(function (t) { return pctAgainst(t, m); });
        }

        /* Between teams of different divisions a head-to-head only counts
           as a sweep once there are three or more of them: one that beat
           all the others, or one that lost to all of them. */
        function sweep(set) {
            if (set.length === 2) {
                against(set[0], 1 << set[1]);
                return rn ? [rw, 2 * rn - rw] : null;
            }
            var any = false;
            var v = set.map(function (t) {
                var beatAll = true, lostAll = true;
                for (var k = 0; k < set.length; k++) {
                    if (set[k] === t) { continue; }
                    against(t, 1 << set[k]);
                    if (!rn) { return 0; }
                    if (rw < 2 * rn) { beatAll = false; }
                    if (rw > 0) { lostAll = false; }
                }
                if (beatAll || lostAll) { any = true; }
                return beatAll ? 1 : (lostAll ? -1 : 0);
            });
            return any ? v : null;
        }

        function divisionRecord(set) {
            return set.map(function (t) { return pctAgainst(t, divMask[teams[t].div]); });
        }

        function conferenceRecord(set) {
            return set.map(function (t) { return pctAgainst(t, confMask[teams[t].conf]); });
        }

        function commonGames(set, least) {
            var m = -1, enough = true;
            for (var k = 0; k < set.length; k++) { m &= met[set[k]]; }
            var v = set.map(function (t) {
                against(t, m);
                if (rn < least) { enough = false; }
                return rn ? rw / rn : 0;
            });
            return enough ? v : null;
        }

        var IN_DIVISION = [
            headToHead, divisionRecord,
            function (set) { return commonGames(set, 0); },
            conferenceRecord
        ];
        var ACROSS = [
            sweep, conferenceRecord,
            function (set) { return commonGames(set, 4); }
        ];
        var LAST = [
            function (set) { return set.map(function (t) { return strength(t, true); }); },
            function (set) { return set.map(function (t) { return strength(t, false); }); }
        ];
        IN_DIVISION = IN_DIVISION.concat(LAST);
        ACROSS = ACROSS.concat(LAST);

        /* The best of a set. Whenever a step thins the field the rule is to
           start again from the first step with whoever is left. Past the
           last step the league goes on to points and then a coin; the order
           the teams came in stands in for both. */
        function best(set, steps) {
            var top = -1, k, left = [];
            for (k = 0; k < set.length; k++) { if (pct[set[k]] > top) { top = pct[set[k]]; } }
            for (k = 0; k < set.length; k++) { if (pct[set[k]] > top - 1e-9) { left.push(set[k]); } }

            while (left.length > 1) {
                var next = null;
                for (var s = 0; s < steps.length && !next; s++) {
                    var v = steps[s](left);
                    if (!v) { continue; }
                    var hi = Math.max.apply(null, v);
                    var kept = left.filter(function (_, i) { return v[i] > hi - 1e-9; });
                    if (kept.length < left.length) { next = kept; }
                }
                if (!next) { return left[0]; }
                left = next;
            }
            return left[0];
        }

        function without(set, t) {
            return set.filter(function (x) { return x !== t; });
        }

        return function seed(results, out) {
            var i, t, c, d;
            res = results;
            W.fill(0); N.fill(0);
            for (i = 0; i < games.length; i++) {
                var g = games[i], r = res[i];
                W[g.h] += r; W[g.a] += 2 - r;
                N[g.h]++; N[g.a]++;
            }
            for (t = 0; t < n; t++) { pct[t] = N[t] ? W[t] / N[t] : 0; }

            var queue = [];
            for (d = 0; d < 8; d++) {
                var set = divTeams[d], order = [];
                while (set.length) {
                    t = best(set, IN_DIVISION);
                    order.push(t);
                    set = without(set, t);
                }
                queue.push(order);
            }

            for (c = 0; c < 2; c++) {
                var qs = queue.filter(function (q) { return q.length && teams[q[0]].conf === c; });
                var rank = 1;
                var winners = qs.map(function (q) { return q.shift(); });
                while (winners.length) {
                    t = best(winners, ACROSS);
                    out[t] = rank++;
                    winners = without(winners, t);
                }
                /* Only a division's best remaining team is ever in the running
                   for the next place, which is the league's rule too. */
                for (;;) {
                    var fronts = [];
                    for (i = 0; i < qs.length; i++) { if (qs[i].length) { fronts.push(qs[i][0]); } }
                    if (!fronts.length) { break; }
                    t = best(fronts, ACROSS);
                    out[t] = rank++;
                    for (i = 0; i < qs.length; i++) { if (qs[i][0] === t) { qs[i].shift(); } }
                }
            }
            return out;
        };
    }

    /* ═══════════════════════════════════════════════
       RUNNING THE SEASON OUT

       Takes games as { h, a, r, p }: r is the result or null, p the
       home team's chance where there is no result yet.

       Hands back one row per run: the seeds, the results of the
       games that were open, and, in an exact run, that ending's
       weight. The random numbers start from the same place every
       time, so the odds only move when a result does.

       An `even` run flips a coin for every game. Its chances mean
       nothing, but it goes looking in corners the real odds hardly
       ever visit, which is what it takes to say a thing can't
       happen. The tree below leans on both.
       ═══════════════════════════════════════════════ */

    function run(teams, games, runs, even) {
        var seed = makeSeeder(teams, games);
        var open = [];
        games.forEach(function (g, i) { if (g.r == null) { open.push(i); } });

        var L = open.length, n = teams.length;
        var exact = L <= EXACT_MAX;
        var K = exact ? Math.pow(2, L) : (runs || RUNS);

        var results = new Uint8Array(K * L);
        var seeds = new Uint8Array(K * n);
        var weight = new Float64Array(K);
        var res = games.map(function (g) { return g.r == null ? 0 : g.r; });
        var out = new Uint8Array(n);
        var state = 0x2f6e2b1;

        function random() {
            state |= 0; state = (state + 0x6d2b79f5) | 0;
            var x = Math.imul(state ^ (state >>> 15), 1 | state);
            x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
            return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
        }

        /* The doubt ties a team's games together without changing the chance
           of any one of them, which is why the spread gives up what the
           doubt adds. */
        var sd = exact || even ? 0 : doubt(L);
        var spread = Math.sqrt(GAME_SPREAD * GAME_SPREAD - 2 * sd * sd);
        var margin = sd ? open.map(function (i) { return uncurve(games[i].p) * GAME_SPREAD; }) : null;
        var off = new Float64Array(n);

        for (var k = 0; k < K; k++) {
            var w = 1;
            if (sd) {
                for (var t = 0; t < n; t++) {
                    off[t] = sd * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
                }
            }
            for (var j = 0; j < L; j++) {
                var g = games[open[j]], p = even ? 0.5 : g.p, home;
                if (sd) { p = curve((margin[j] + off[g.h] - off[g.a]) / spread); }
                if (exact) {
                    home = (k >>> j) & 1;
                    w *= home ? p : 1 - p;
                } else {
                    home = random() < p;
                }
                res[open[j]] = home ? HOME : AWAY;
                results[k * L + j] = home ? 1 : 0;
            }
            weight[k] = exact ? w : 1 / K;
            seed(res, out);
            seeds.set(out, k * n);
        }

        return { n: n, K: K, L: L, open: open, exact: exact, results: results, seeds: seeds, weight: weight };
    }

    /* The run with the real odds and, unless that tried everything, an even
       one to go with it: a longer one, since it is there to find exceptions. */
    function runs(teams, games) {
        var sim = run(teams, games);
        return sim.exact ? [sim] : [sim, run(teams, games, 3 * RUNS, true)];
    }

    /* ═══════════════════════════════════════════════
       ASKING A FINISHED RUN
       ═══════════════════════════════════════════════ */

    /* The worst seed that still counts as getting there. */
    var GOALS = { playoffs: 7, division: 4, top: 1 };

    /* For one team: the chance of each goal, and of each finish. */
    function summary(sim, t) {
        var seed = [];
        for (var s = 0; s <= 16; s++) { seed.push(0); }
        for (var k = 0; k < sim.K; k++) { seed[sim.seeds[k * sim.n + t]] += sim.weight[k]; }
        function upTo(m) {
            var sum = 0;
            for (var s = 1; s <= m; s++) { sum += seed[s]; }
            return Math.min(1, sum);
        }
        return { seed: seed, playoffs: upTo(7), division: upTo(4), top: upTo(1) };
    }

    /* What one game does to one team's chance of a goal. */
    function swing(sim, t, goal, game) {
        var j = sim.open.indexOf(game), most = GOALS[goal];
        var runs = [0, 0], hits = [0, 0];
        for (var k = 0; k < sim.K; k++) {
            var home = sim.results[k * sim.L + j], w = sim.weight[k];
            runs[home] += w;
            if (sim.seeds[k * sim.n + t] <= most) { hits[home] += w; }
        }
        return {
            home: runs[1] > 0 ? hits[1] / runs[1] : null,
            away: runs[0] > 0 ? hits[0] / runs[0] : null
        };
    }

    /* ═══════════════════════════════════════════════
       THE TREE

       How a team gets there or doesn't, as a tree of results. It
       goes through the team's own games first, a win one way and a
       loss the other, and then through whichever other game does
       most to settle what is left. A branch ends when every run
       that went that way agrees: in, or out.

       With more than two of its own games left a branch for each
       result would be too many, so the first fork is how many of
       them it wins.

       `runs` is the run with the real odds, then the even one if
       there is one. Chances come from the first alone.
       ═══════════════════════════════════════════════ */

    /* Below this many runs a side a split is mostly noise. An exact run has
       no noise in it. */
    var ENOUGH = 60;

    /* As many endings as usually stand side by side, and as many other games
       in a row as anybody will follow. */
    var LEAVES = 10, HELP = 5;

    function tree(runs, t, goal, games, endings) {
        var sim = runs[0], L = sim.L, most = GOALS[goal];
        var mine = [], others = [];
        sim.open.forEach(function (gi, j) {
            (games[gi].h === t || games[gi].a === t ? mine : others).push(j);
        });
        mine.sort(function (a, b) { return games[sim.open[a]].week - games[sim.open[b]].week; });

        /* Every run that goes a given way, one list for each set of runs. */
        function pick(rows, keep) {
            return rows.map(function (list, r) { return list.filter(function (k) { return keep(runs[r], k); }); });
        }

        function node(rows, used) {
            var share = 0, hits = 0, isIn = true, isOut = true, top = true, wild = true;
            rows.forEach(function (list, r) {
                var one = runs[r];
                list.forEach(function (k) {
                    var seed = one.seeds[k * one.n + t], hit = seed <= most;
                    if (hit) { isOut = false; } else { isIn = false; }
                    if (seed > 4) { top = false; } else { wild = false; }
                    if (!r) { share += one.weight[k]; if (hit) { hits += one.weight[k]; } }
                });
            });
            return {
                rows: rows, used: used, share: share, chance: share ? hits / share : 0,
                end: !rows[0].length ? 'never' : isIn ? 'in' : isOut ? 'out' : null,
                how: isIn && goal === 'playoffs' ? (top ? 'division' : wild ? 'wild' : '') : '',
                fork: null
            };
        }

        function fork(from, j, own) {
            var g = games[sim.open[j]];
            var home = node(pick(from.rows, function (one, k) { return one.results[k * L + j] === 1; }), from.used.concat([j]));
            var away = node(pick(from.rows, function (one, k) { return one.results[k * L + j] === 0; }), from.used.concat([j]));
            var ways = [{ win: g.h, lose: g.a, to: home }, { win: g.a, lose: g.h, to: away }];
            /* What helps goes first. For its own games that is always a win. */
            if (own ? g.a === t : away.chance > home.chance) { ways.reverse(); }
            return { game: sim.open[j], own: own, ways: ways };
        }

        /* How many it wins, neighbors that end the same way put together. */
        function count(from) {
            var side = mine.map(function (j) { return games[sim.open[j]].h === t ? 1 : 0; }), ways = [];
            function wins(one, k) {
                var w = 0;
                mine.forEach(function (j, i) { if (one.results[k * L + j] === side[i]) { w++; } });
                return w;
            }
            for (var w = mine.length; w >= 0; w--) {
                var to = node(pick(from.rows, function (one, k) { return wins(one, k) === w; }), mine.slice());
                var last = ways[ways.length - 1];
                if (to.end === 'never') { continue; }
                if (last && last.to.end && last.to.end === to.end && last.to.how === to.how) {
                    last.to.share += to.share;
                    last.lo = w;
                } else { ways.push({ hi: w, lo: w, to: to }); }
            }
            return { count: mine.length, own: true, ways: ways };
        }

        function grow(from, i) {
            if (from.end || i >= mine.length) { return; }
            from.fork = fork(from, mine[i], true);
            from.fork.ways.forEach(function (way) { grow(way.to, i + 1); });
        }

        /* The other game that says most about how a branch will end. */
        function nextHelp(from) {
            var best = null, most = 0;
            if (from.used.length - Math.min(mine.length, from.used.length) >= HELP) { return null; }
            others.forEach(function (j) {
                if (from.used.indexOf(j) >= 0) { return; }
                var n = [0, 0], w = [0, 0], hit = [0, 0], ends = [true, true, true, true];
                from.rows.forEach(function (list, r) {
                    var one = runs[r];
                    list.forEach(function (k) {
                        var h = one.results[k * L + j], got = one.seeds[k * one.n + t] <= GOALS[goal];
                        ends[got ? h : h + 2] = false;
                        if (!r) { n[h]++; w[h] += one.weight[k]; if (got) { hit[h] += one.weight[k]; } }
                    });
                });
                if (Math.min(n[0], n[1]) < (sim.exact ? 1 : ENOUGH)) { return; }
                var a = hit[0] / w[0], b = hit[1] / w[1], q = w[1] / (w[0] + w[1]);
                /* How much of the doubt it takes away, and then some for a side
                   that is over once the result is in. */
                var worth = q * (1 - q) * (a - b) * (a - b);
                if (ends[0] || ends[2]) { worth += 0.12 * (1 - q); }
                if (ends[1] || ends[3]) { worth += 0.12 * q; }
                if (Math.abs(a - b) < 0.05 && worth < 0.05) { return; }
                if (worth > most) { most = worth; best = j; }
            });
            return best;
        }

        var root = node(runs.map(function (one) {
            var list = [];
            for (var k = 0; k < one.K; k++) { if (one.weight[k] > 0) { list.push(k); } }
            return list;
        }), []);
        if (!root.end) {
            if (mine.length > 2) { root.fork = count(root); } else { grow(root, 0); }
        }

        /* Then the branches still in doubt, the likeliest first, until there is
           no more room. */
        function leaves(from) {
            return from.fork ? from.fork.ways.reduce(function (l, way) { return l.concat(leaves(way.to)); }, []) : [from];
        }
        for (;;) {
            var now = leaves(root);
            if (now.length >= (endings || LEAVES)) { break; }
            var open = now.filter(function (l) { return !l.end && !l.done; })
                .sort(function (a, b) { return b.share * b.chance * (1 - b.chance) - a.share * a.chance * (1 - a.chance); })[0];
            if (!open) { break; }
            var j = nextHelp(open);
            if (j === null) { open.done = true; } else { open.fork = fork(open, j, false); }
        }

        (function tidy(from) {
            delete from.rows; delete from.used; delete from.done;
            if (from.fork) { from.fork.ways.forEach(function (way) { tidy(way.to); }); }
        })(root);
        return root;
    }

    root.MKCOdds = {
        tree: tree,
        HOME: HOME, TIE: TIE, AWAY: AWAY,
        makeSeeder: makeSeeder,
        chance: chance,
        run: run,
        runs: runs,
        summary: summary,
        swing: swing
    };

    /* ═══════════════════════════════════════════════
       AS A WORKER
       ═══════════════════════════════════════════════ */

    if (typeof document === 'undefined' && typeof root.postMessage === 'function') {
        root.onmessage = function (e) {
            var sims = runs(e.data.teams, e.data.games), move = [];
            sims.forEach(function (one) { move.push(one.results.buffer, one.seeds.buffer, one.weight.buffer); });
            root.postMessage(sims, move);
        };
    }
})(typeof self !== 'undefined' ? self : this);
