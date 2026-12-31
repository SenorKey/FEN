/* ═══════════════════════════════════════════════
   football.js — /my-kings-cadence
   frontendneeded.com

   Draws the football that every tab's heading is printed on.

   A football is a curve spun round its long axis, so one curve,
   girth(), decides everything here. Seen from the side, any line
   that runs from tip to tip along the hide is that same curve
   made flatter: at 1 it is the edge of the ball, at 0 a straight
   line through the middle, and at -1 the edge on top. The seam,
   the laces, the grain and both lines of print are all laid along
   lines like that, which is what makes the print bend with the
   ball.

   Loaded before my-kings-cadence.js, which puts it on the page.
   ═══════════════════════════════════════════════ */

(function (root) {
    'use strict';

    /* In units of the drawing: its size, the middle of the ball, and half its
       length and height. */
    var WIDE = 300, HIGH = 148, X = 150, Y = 72, LONG = 146, TALL = 66;

    /* How blunt the ends are. A half would be an ellipse and one a lens with
       points on it; a real ball is in between. */
    var BLUNT = 0.62;

    /* The ball is tipped a little toward the reader, to show its laces, so the
       seam lies just under the middle. */
    var SEAM = 0.12;

    /* Where the print is centred, above the seam and below it, how far out it
       may go, and the biggest it gets. */
    var TITLE = { at: -0.33, reach: 104, size: 52, font: '900 100px "Sofia Sans Extra Condensed", "Arial Narrow", Impact, sans-serif', space: 0.02 };
    var LINE = { at: 0.4, reach: 103, size: 16.5, font: '600 100px "Sofia Sans Semi Condensed", "Arial Narrow", sans-serif', space: 0.01 };

    function girth(x) {
        var u = x / LONG;
        return u * u >= 1 ? 0 : TALL * Math.pow(1 - u * u, BLUNT);
    }

    function n(v) { return String(Math.round(v * 10) / 10); }

    /* A line along the hide, at `k` of the way out from the middle. The points
       crowd together toward the tips, where it turns fastest. */
    function along(k, from, to) {
        var d = '', a = Math.acos(from / LONG), b = Math.acos(to / LONG);
        for (var i = 0; i <= 60; i++) {
            var x = LONG * Math.cos(a + (b - a) * i / 60);
            d += (i ? 'L' : 'M') + n(X + x) + ' ' + n(Y + k * girth(x));
        }
        return d;
    }

    /* ── The hide ──

       The pebbles are spread evenly over the round of the ball and then seen
       from the side, so they close up toward the edges the way real ones do.
       Three sizes will do for how much each is turned away. */
    function pebbles() {
        var sets = ['', '', ''], gap = 3.9, row = 0;
        for (var x = -LONG + 2; x < LONG - 1; row++) {
            var r = girth(x), lean = (girth(x + 0.5) - girth(x - 0.5));
            for (var turn = -Math.PI / 2 + (row % 2) * gap / 2 / Math.max(r, 1); turn < Math.PI / 2; turn += gap / Math.max(r, 2)) {
                /* Off the grid by a hair, always the same hair. */
                var off = Math.sin(row * 12.9898 + turn * 78.233) * 0.55;
                var facing = Math.cos(turn);
                sets[facing > 0.75 ? 0 : facing > 0.42 ? 1 : 2] += 'M' + n(X + x + off) + ' ' + n(Y + r * Math.sin(turn) - off * 0.6) + 'h.01';
            }
            x += gap * 0.87 / Math.sqrt(1 + lean * lean);
        }
        return sets;
    }

    function grain() {
        var widths = [2, 1.6, 1.1];
        return pebbles().map(function (d, i) {
            return '<path d="' + d + '" stroke-width="' + widths[i] + '"/>';
        }).join('');
    }

    /* ── The laces ── eight across, as on an NFL ball, and the one they are
       threaded over. */
    function laces() {
        var cords = '', holes = '';
        for (var i = 0; i < 8; i++) {
            var x = -37 + i * 74 / 7, r = girth(x);
            cords += 'M' + n(X + x) + ' ' + n(Y - r - 1.6) + 'V' + n(Y - r * 0.81);
            holes += 'M' + n(X + x) + ' ' + n(Y - r * 0.795) + 'h.01';
        }
        var under = along(-0.925, -44, 44);
        return '<g fill="none" stroke-linecap="round">' +
            '<path d="' + along(-0.74, -52, 52) + '" stroke="#2c1206" stroke-opacity=".45" stroke-width=".9" stroke-dasharray="2.2 1.8"/>' +
            '<path d="' + along(-0.915, -46, 46) + '" stroke="#210c03" stroke-opacity=".8" stroke-width="5"/>' +
            '<path d="' + holes + '" stroke="#210c03" stroke-width="6.6"/>' +
            '<path d="' + cords + '" stroke="#210c03" stroke-opacity=".55" stroke-width="5" transform="translate(1.3 1.3)"/>' +
            '<path d="' + under + '" stroke="#cdbb9c" stroke-width="3.2"/><path d="' + under + '" stroke="#f6ecd9" stroke-width="1.7" transform="translate(0 -.5)"/>' +
            '<path d="' + cords + '" stroke="#cbb898" stroke-width="4.8"/>' +
            '<path d="' + cords + '" stroke="#fffaf0" stroke-width="2.9" transform="translate(-.5 -.4)"/></g>';
    }

    /* Little puckers where the thread pulls the two panels together. */
    function puckers(far) {
        var d = '';
        for (var x = -far; x <= far; x += 5.2) {
            var y = Y + SEAM * girth(x);
            d += 'M' + n(X + x) + ' ' + n(y - 2.6) + 'v5.4';
        }
        return d;
    }

    /* Everything but the print, which is the same whatever it says. The ball,
       then in `over` what lies on top of the print as well: the shading and a
       trace of the pebbles, so that it is in the hide and not on it. With arrows
       in the tips the seam stops short of them. */
    var art = {};

    function draw(arrows) {
        if (art[arrows]) { return art[arrows]; }
        var edge = along(1, -LONG, LONG) + along(-1, LONG, -LONG).replace('M', 'L') + 'Z';
        var end = arrows ? LONG - 40 : LONG, seam = along(SEAM, -end, end);
        art[arrows] = {
            under: '<defs>' +
                '<radialGradient id="mkc-hide" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(138 42) scale(172 92)">' +
                '<stop offset="0" stop-color="#b8683a"/><stop offset=".45" stop-color="#95502a"/><stop offset="1" stop-color="#6a3115"/></radialGradient>' +
                '<radialGradient id="mkc-ground"><stop offset="0" stop-color="#10232e" stop-opacity=".34"/><stop offset="1" stop-color="#10232e" stop-opacity="0"/></radialGradient>' +
                /* Both of the lights fade out before they get to the tips. */
                '<linearGradient id="mkc-shine" gradientUnits="userSpaceOnUse" x1="28" y1="0" x2="250" y2="0"><stop offset="0" stop-color="#ffe3c4" stop-opacity="0"/>' +
                '<stop offset=".45" stop-color="#ffe3c4" stop-opacity=".42"/><stop offset="1" stop-color="#ffe3c4" stop-opacity="0"/></linearGradient>' +
                '<linearGradient id="mkc-rim" gradientUnits="userSpaceOnUse" x1="30" y1="0" x2="270" y2="0"><stop offset="0" stop-color="#e9a878" stop-opacity="0"/>' +
                '<stop offset=".5" stop-color="#e9a878" stop-opacity=".34"/><stop offset="1" stop-color="#e9a878" stop-opacity="0"/></linearGradient>' +
                '<clipPath id="mkc-edge"><path d="' + edge + '"/></clipPath>' +
                '<filter id="mkc-soft" filterUnits="userSpaceOnUse" x="0" y="0" width="300" height="148"><feGaussianBlur stdDeviation="7"/></filter>' +
                '<filter id="mkc-softer" filterUnits="userSpaceOnUse" x="0" y="0" width="300" height="148"><feGaussianBlur stdDeviation="4.5"/></filter>' +
                '<g id="mkc-grain" fill="none" stroke-linecap="round">' + grain() + '</g></defs>' +
                '<ellipse cx="150" cy="138" rx="104" ry="9" fill="url(#mkc-ground)"/>' +
                '<path d="' + edge + '" fill="url(#mkc-hide)"/>' +
                '<g clip-path="url(#mkc-edge)" fill="none">' +
                '<use href="#mkc-grain" stroke="#2a0f04" stroke-opacity=".27" transform="translate(.45 .55)"/>' +
                '<use href="#mkc-grain" stroke="#ffd2a4" stroke-opacity=".18" transform="translate(-.3 -.35)"/>' +
                '<path d="' + seam + '" stroke="#2a0f04" stroke-opacity=".34" stroke-width="9" filter="url(#mkc-softer)"/>' +
                '<path d="' + puckers(end - 14) + '" stroke="#2a0f04" stroke-opacity=".28" stroke-width=".9"/>' +
                '<path d="' + seam + '" stroke="#e0a277" stroke-opacity=".6" stroke-width="1.3" transform="translate(0 1.9)"/>' +
                '<path d="' + seam + '" stroke="#270d03" stroke-width="2.3"/></g>',
            over: '<g clip-path="url(#mkc-edge)" fill="none">' +
                '<use href="#mkc-grain" stroke="#7a4526" stroke-opacity=".2" transform="translate(.45 .55)"/>' +
                '<path d="' + along(-0.6, -122, 100) + '" stroke="url(#mkc-shine)" stroke-width="13" filter="url(#mkc-softer)"/>' +
                '<path d="' + edge + '" stroke="#220b02" stroke-opacity=".72" stroke-width="20" filter="url(#mkc-soft)"/>' +
                '<path d="' + along(0.955, -120, 120) + '" stroke="url(#mkc-rim)" stroke-width="1.6"/></g>' +
                '<path d="' + edge + '" fill="none" stroke="#2c1105" stroke-width="1.6"/>' + laces()
        };
        return art[arrows];
    }

    /* ── The print ──

       Letters get narrower toward the tips as well as shorter, half as fast.
       This is how far from the middle a letter comes out on the ball for how
       far along the line it is, a unit at a time. */
    function narrow(x) { return Math.sqrt(girth(x) / TALL); }

    var out = [0];
    while (out[out.length - 1] < LONG - 8) { out.push(out[out.length - 1] + narrow(out[out.length - 1])); }

    function place(s) {
        var far = Math.min(Math.abs(s), out.length - 1.001), i = Math.floor(far);
        return (s < 0 ? -1 : 1) * (out[i] + (out[i + 1] - out[i]) * (far - i));
    }

    var pen = document.createElement('canvas').getContext('2d');

    /* A letter at a time, each moved to its place on its line, slanted to the
       slope there and stretched to the height. The upright strokes stay upright,
       as they do on a ball seen from the side. */
    function bend(text, how, arched) {
        pen.font = how.font;
        var ends = [0], i;
        for (i = 1; i <= text.length; i++) { ends.push(pen.measureText(text.slice(0, i)).width / 100 + i * how.space); }
        var all = ends[text.length] - how.space, reach = 0;
        while (reach < out.length - 1 && out[reach] < how.reach) { reach++; }
        var size = Math.min(how.size, 2 * reach / all), caps = pen.measureText('H').actualBoundingBoxAscent / 100;
        var foot = how.at + size * caps / 2 / TALL;

        return text.split('').map(function (c, i) {
            if (c === ' ') { return ''; }
            var x = place(size * ((ends[i] + ends[i + 1] - how.space) / 2 - all / 2)), r = girth(x);
            var wide = size / 100 * narrow(x), tall = size / 100 * (arched ? r / TALL : narrow(x));
            var slope = (arched ? how.at : foot) * (girth(x + 0.5) - girth(x - 0.5));
            return '<text transform="matrix(' + [wide.toFixed(4), (wide * slope).toFixed(4), 0, tall.toFixed(4), (X + x).toFixed(2), (Y + foot * r).toFixed(2)].join(' ') + ')">' +
                c.replace('&', '&amp;').replace('<', '&lt;') + '</text>';
        }).join('');
    }

    root.MKCFootball = {
        /* What has to be there before the letters can be measured. */
        fonts: [TITLE.font, LINE.font],
        /* The whole ball. It is pressed into the hide: dark above the letters,
           light below. */
        draw: function (title, line, arrows) {
            var ball = draw(!!arrows);
            return '<svg class="ball-art" viewBox="0 0 ' + WIDE + ' ' + HIGH + '" aria-hidden="true" focusable="false">' + ball.under +
                '<use href="#ball-print" fill="#240c02" fill-opacity=".8" transform="translate(-.3 -1.1)"/>' +
                '<use href="#ball-print" fill="#ffd9b3" fill-opacity=".3" transform="translate(.2 1)"/>' +
                '<g fill="#fdf1dc"><g id="ball-print"><g class="ball-title">' + bend(title.toUpperCase(), TITLE, true) + '</g>' +
                '<g class="ball-line">' + bend(line, LINE, false) + '</g></g></g>' + ball.over + '</svg>';
        }
    };
})(window);
