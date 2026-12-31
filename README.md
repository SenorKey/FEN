# frontendneeded.com

Personal website for Ki-Jana Panzarella (Key). Self-hosted 24/7 on a
repurposed PC running Fedora Linux with Apache. Deployed via GitHub,
managed through the CLI.

Live at [frontendneeded.com](https://frontendneeded.com)

---

## Stack

- HTML, CSS, vanilla JavaScript
- React (CDN-loaded, no build step) for the Match Analysis tool
- Apache on Fedora Linux (self-hosted)
- GitHub for version control and deployment

## Pages

**Public:**

- `/` — Home / about
- `/hire-me/` — The résumé as a cross-section: a table of eight layers (people at the top,
  hardware at the bottom) against every job and project, then the same eight layers down
  the page with a line for each dot. A lens (`?lens=software`, `support`, `all`; automation
  is the default) decides which lines stand open. The assistant is Llama 3 via Ollama behind
  `/api/chat`; what it knows is read off the page by `hire-me.js`, with the rules and the
  few extra facts in `sys-prompt.js`. Three questions at the foot post to
  `/api/suggest/hire-me`, a route on the Preside by Side suggestion service. Standalone,
  same reason as `/case-chronicle/`
- `/tarella-notes/` — iOS app showcase
- `/tarella-privacy-policy/` — Privacy policy for Tarella Notes
- `/wfpc/` — Warframe Price Checker
- `/wfpc-privacy-policy/` — Privacy policy for Warframe Price Checker
- `/match-analysis-ad/` — Promo page for the Match Analysis tool
- `/preside-by-side-ad/` — Promo page for Preside by Side (presidential misconduct comparison)
- `/preside-by-side/` — Side-by-side presidential misconduct comparison app
- `/fresh-pull/` — One-click browsing data cleaner for Chrome
- `/pursuit-of-jade/` — Who's who in the show *Pursuit of Jade*, by episode: ranks, family trees
  and a map of places, showing nothing past the episode picked. `index.html` and the
  painted title, `title.webp`.
  **Its data holds the whole story**, so read the page, not the source, if you're still watching
- `/trtbench/` — YOLOv8n object-detection benchmarks across PyTorch, ONNX Runtime, and TensorRT
- `/case-chronicle/` — Court cases read end to end, built from the public docket. A hub listing
  the cases, and under it a page per case holding the masthead, four doors and the notes. Each
  door opens one view of the case on a page of its own: `flow/`, `chronology/`, `argument/` and
  `courtroom/`. Every page loads `case-chronicle/chronicle.css` and `chronicle.js`, which
  name no case between them, so adding a case is HTML and a run of
  `case-chronicle/search/build.py`, which writes the search index. Standalone: they do not
  load the shared stylesheet, since the golden-ratio shell pins the body to 100vh and these are
  scrolling documents
  - `/case-chronicle/doe-v-bonnell/` — *Doe v. Bonnell II*, from the full public docket
  - `/case-chronicle/depp-v-heard/` — *Depp v. Heard*, from the Fairfax record, the court's own
    published letter opinions, and both parties' deposition transcripts. Carries its own
    stylesheet: the two side inks are sampled off the portraits in its masthead
  - `/doe-v-bonnell/` — where that page used to live. A stub that canonicalises and refreshes
    to the new URL, because the old one is indexed. Replaceable with a one-line Apache 301

**Hidden / unlisted** (excluded from sitemap and disallowed in robots.txt):

- `/match-analysis/` — Live tactical scouting React app (`noindex,nofollow`)
- `/my-kings-cadence/` — NFL schedules, scores and standings (`noindex,nofollow`): the current
  week's slate in the reader's own time zone, any team's season, the AFC/NFC tables, and the
  playoff picture (2020 on): a bracket, the race for each spot, and a win/lose flow chart for
  every team still in it. Laid out as a coach's call sheet, with a stadium's empty stands round
  it (`stands.svg`). Teams the reader follows are kept in `localStorage` (`mkc:follow`) and
  circled on the week's slate. A game abroad gets a card under the flag of the country ESPN
  names; a new country needs one drawn (`FLAGS`). Any season back to 2002 — the first year of
  the current eight-division shape — can be browsed.
  `playoff-odds.js` works out the chances in the browser from ESPN's chance for each game, and
  `football.js` draws the ball that every tab's heading is printed on.
  The four scripts and the stylesheet carry a `?v=` in `index.html`, and `stands.svg` one in
  the stylesheet; change it with them.
  Reads ESPN's public keyless endpoints straight from the browser, so there is nothing to host
  and nothing to rotate. Standalone page, same reason as `/case-chronicle/`. Deliberately *not*
  in robots.txt: a Disallow would stop crawlers reading its `noindex`
- `/case-chronicle/commonwealth-v-clancy/` — section skeleton (`noindex,nofollow`, and out of
  the sitemap). The masthead docket facts and the Notes are researched and cited; the three
  sections between them are not. Listed on the Chronicle hub as in-progress. Lift the `robots`
  meta and add the URL to `sitemap.xml` on the commit that fills it in
- `/cheatsheet/` — Personal Java cheat sheet (`noindex,nofollow`, linked from nowhere). One
  self-contained `index.html`, added to a lesson at a time by Claude following the lesson
  plan in `~/JavaLessons/LESSON_PLAN.md`. Kept out of robots.txt for the same reason as
  `/my-kings-cadence/`
- `/etc/` — Ephemeral thought collection
- `/diet/` — Personal daily reset checklist
- `/gallimaufry/` — Returns 404 via `.htaccess`

Plus a custom `/404.html` for unmatched routes.

## Structure

- `index.html`, `home.css`, `home.js` — Home page at the root
- `assets/css/styles.css` — Shared base styles (golden-ratio shell, nav, typography, gallery)
- `assets/js/gallery.js` — Shared photo-gallery cycler
- `assets/fonts/` — Self-hosted woff2. Bricolage Grotesque (variable, 200–800) is the
  site face. DM Sans and Playfair Display are still shipped: the Preside by Side,
  Match Analysis and Incisor apps are deliberately pinned to them and do not follow
  the shared stylesheet
- `assets/images/` — Site images, OG cards, gallery shots
- One folder per page, each containing `index.html` + a page-specific `.css` (and `.js` where needed)
- Match Analysis lives in `/match-analysis/` as four split JSX files (`app.jsx`, `pitch.jsx`, `scouting-form.jsx`, `timeline.jsx`) loaded in order via Babel-standalone — no bundler

## Deployment

Changes are pushed to GitHub from either machine, then pulled on the server:

```bash
git pull origin main
```

from `/var/www/frontendneeded.com/` on the Fedora machine.

## Local Development

To preview the site locally, run this from the project root:

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080`. The `/api/chat` endpoint on the hire-me page is the Ollama
instance on the live server, so on a plain static server the assistant says it cannot be
reached. To watch it work locally, run `python3 hire-me/.claude/serve.py` instead and open
`http://localhost:8766/hire-me/`: it serves the repo and answers `/api/chat` with a stand-in
that speaks Ollama's streaming format (canned words, not the model). The file's header says
how to point the feedback form at a local copy of the suggestion service too.