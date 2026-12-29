# Suggestion intake service — deployment & runbook

Operational reference for the **Preside by Side** suggestion-box backend.
This documents the live setup so future-you (or a fresh machine) can rebuild
or diagnose it without having to reverse-engineer the moving parts.

The webhook URL itself is never in this file or anywhere in the repo — it
lives only in `/etc/preside-by-side/config.env` on the server.

There are now **four** webhooks the service uses:

- `DISCORD_WEBHOOK_URL` — the suggestions queue channel ("Paul Revere" embeds).
- `CASE_WEBHOOK_URL` — *optional* corrections channel for the Case Chronicle
  pages ("Court Reporter" embeds). One channel for all cases; the embed title
  names the case the correction came from, taken from `CHRONICLE_CASES` in
  `suggest.py` rather than from the request. Falls back to the older
  `DOE_WEBHOOK_URL`, then to `DISCORD_WEBHOOK_URL`, so an existing config
  keeps working across this deploy with nothing changed.
- `HIRE_ME_WEBHOOK_URL` — *optional* channel for answers to the three
  questions at the foot of `/hire-me/` ("Front Desk" embeds). Falls back to
  `DISCORD_WEBHOOK_URL`, so the route works on the config already deployed.
  The route is `/suggest/hire-me`, reached at `/api/suggest/hire-me` through
  the existing `/api/suggest` proxy line (it forwards by prefix, so Apache
  needs no change). It needs the service restarted once after the pull that
  adds it, since the running process holds the old code; until then the form
  on the page reports that it could not send. Rows go to the
  `hire_me_feedback` table, which the service creates on start.
- `LOG_WEBHOOK_URL` — *optional* alerts channel: service start/stop, global
  rate-limit trips, suggestion-webhook failures, origin-probe alerts (one IP
  exceeding `ORIGIN_REJECT_THRESHOLD` bad-Origin requests in
  `ORIGIN_REJECT_WINDOW_SEC`), and unhandled exceptions. Put this in a
  *different* channel with a *different* webhook URL so the two can be
  rotated independently. If unset, the service runs identically but with
  journalctl as the only log sink.
- `QUIZ_WEBHOOK_URL` — *optional* channel for finished Case Chronicle
  quizzes, one line per finish, every quiz in the one channel. Falls back to
  `LOG_WEBHOOK_URL`. A run the quiz review sets aside is posted too, its
  line ending in `set aside: <reason>`. With `QUIZ_LOG_TO_DISCORD=0` every
  finish stays in journalctl only. Quiz rate-limit warnings
  stay in the alerts channel. Needs a restart to take effect.
- `QUIZ_WEBHOOK_URL_<QUIZ>` — *optional* channel of one quiz's own, named
  by its slug in capitals with dashes as underscores, e.g.
  `QUIZ_WEBHOOK_URL_DEPP_V_HEARD`. That quiz's finishes go there instead of
  `QUIZ_WEBHOOK_URL`'s channel; quizzes without one stay there. Needs a
  restart to take effect.

---

## Architecture

```
Browser ──POST /api/suggest──> Apache ──proxy──> Python service (Flask)
        ──POST /api/rate────>  :443             127.0.0.1:8787
        ──GET  /api/ratings/X─>                    │
                                        ┌──────────┼──────────┐
                                        ▼                     ▼
                                  SQLite                Discord webhook
                                  /var/lib/...          (Paul Revere embed)
```

- The browser POSTs same-origin to `/api/suggest` (suggestions) or
  `/api/rate` (severity ratings), and GETs aggregate averages from
  `/api/ratings/<president>`. The page never sees the Discord webhook URL.
- Apache reverse-proxies all three paths to `http://127.0.0.1:8787/...`
  inside the existing `frontendneeded.com` SSL vhost. Same pattern as
  `/api/chat` → Ollama.
- The Flask service validates the payload (Origin header, honeypot, length
  caps, URL scheme on `source`, bar-id alphabet on ratings), writes to
  SQLite, and (for `/suggest`) fires the Discord embed best-effort. A
  Discord outage does **not** fail the user request — the row is already
  durable on disk.
- Suggestions: `status` column lifecycles `pending` → `processing` →
  `reviewed`/`rejected`/`added` for the (future) AI consumer.
- Ratings: stored one row per `(bar_id, ip_hash)`; updates upsert and
  bump `write_count`. The public aggregate endpoint only surfaces bars
  whose non-quarantined vote count meets `RATING_MIN_DISPLAY` (default 1
  — every bar with votes is reported; the others' ratings view shows
  the vote count next to each average).

---

## File inventory

### In the repo (`preside-by-side/server/`)

| File | Purpose |
|---|---|
| `suggest.py` | The Flask service. Routes: `POST /suggest`, `POST /rate`, `GET /ratings/<president>`. |
| `backfill_bar_ids.py` | One-off (idempotent) script: assigns stable 10-char `id`s to bars in `data/presidents/*.json` so the ratings table has a stable foreign key. Re-run after authoring new bars. |
| `quizzes.py` | The Case Chronicle quizzes: each quiz's question ids and reader types, in page order, its `result_seed`, and its exit poll if it has one (`poll`). Read by `suggest.py` and `quiz_stats.py`. |
| `quiz_stats.py` | Read-only quiz report: answers per question, labels awarded, runs, finish rate, readers, per day; the exit poll; `--csv answers\|results\|polls` dumps the rows. Run as `sudo -u preside python3 quiz_stats.py`. |
| `quiz_report.py` | Read-only side-by-side report, set-aside runs included: reader types, each question's Yes/Unsure/No, the exit poll, and where readers came from, their devices and browsers (matched to Apache's log), in columns Before/Since a `--split` time, All and Today. `--add-from` adds rows found only in a backup. `--by community` (or `found`, `age`, `gender`, `education`) makes the columns the answers to that exit poll question instead. Run as `sudo python3 quiz_report.py`: it reads the logs as root, then switches to the database's owner before opening it. |
| `quiz_review.py` | Optional, machine-local, not in the repository (`.gitignore`). If present beside `suggest.py`, it reviews quiz runs and may set one aside: kept in the database with `quarantined = 1`, a reason (`quarantine_reason`) and a note on what it saw (`quarantine_note`), left out of every count, and answered as normal. The moment a run is set aside, the reason and note go to journalctl (`quiz run … set aside: …`), and a finish line in Discord ends with them. Without the file, nothing is set aside. |
| `requirements.txt` | `flask`, `gunicorn`, `requests`. |
| `config.env.example` | Template for `/etc/preside-by-side/config.env`. |
| `preside-by-side-suggest.service` | systemd unit. |
| `apache-snippet.conf` | Reference copy of the Apache directives. |
| `.gitignore` | Belt-and-suspenders against committing the real config or a stray DB. |
| `DEPLOYMENT.md` | This file. |

### On the Fedora server

| Path | Owner / mode | Contents |
|---|---|---|
| `/var/www/frontendneeded.com/preside-by-side/` | normal repo perms | The repo (git pull target). |
| `/etc/systemd/system/preside-by-side-suggest.service` | `root:root 0644` | systemd unit (copy of the repo file). |
| `/etc/preside-by-side/config.env` | `root:preside 0640` | Real webhook URL + service config. |
| `/var/lib/preside-by-side/suggestions.db` | `preside:preside 0644` | SQLite — `suggestions` queue **and** `ratings` table. Single file; same DB connection. |
| `/etc/httpd/conf.d/frontendneeded.com-le-ssl.conf` | system | Apache vhost (manually edited to add `<Location /api/suggest>`). |

The service runs as the unprivileged `preside` system user (no shell, no home).

---

## First-time setup (condensed)

Assumes the repo is already at `/var/www/frontendneeded.com/preside-by-side/`
on the Fedora box and the new code has been pulled.

```bash
# 1. Python deps (prefer dnf over pip on Fedora — PEP 668).
sudo dnf install -y python3-flask python3-gunicorn python3-requests sqlite

# 2. Service user + dirs.
sudo useradd --system --no-create-home --shell /sbin/nologin preside
sudo mkdir -p /var/lib/preside-by-side /etc/preside-by-side
sudo chown preside:preside /var/lib/preside-by-side
sudo chmod 750 /var/lib/preside-by-side

# 3. Config file with the real Discord webhook URL.
sudo cp server/config.env.example /etc/preside-by-side/config.env
sudoedit /etc/preside-by-side/config.env     # paste real DISCORD_WEBHOOK_URL
sudo chown root:preside /etc/preside-by-side/config.env
sudo chmod 640 /etc/preside-by-side/config.env

# 4. systemd unit.
sudo cp server/preside-by-side-suggest.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now preside-by-side-suggest

# 5. Apache vhost — add inside the existing <VirtualHost *:443> for
#    frontendneeded.com, right after the </Location> for /api/chat:
#
#        <Proxy http://127.0.0.1:8787/*>
#            Require all granted
#        </Proxy>
#        <Location /api/suggest>
#            ProxyPass http://127.0.0.1:8787/suggest
#            ProxyPassReverse http://127.0.0.1:8787/suggest
#            Require all granted
#        </Location>
#        <Location /api/rate>
#            ProxyPass http://127.0.0.1:8787/rate
#            ProxyPassReverse http://127.0.0.1:8787/rate
#            Require all granted
#        </Location>
#        # ratings has a path parameter; ProxyPassMatch forwards <president>.
#        ProxyPassMatch ^/api/ratings/(.*)$ http://127.0.0.1:8787/ratings/$1
#        ProxyPassReverse /api/ratings/ http://127.0.0.1:8787/ratings/
#
#        <Directory /var/www/frontendneeded.com/preside-by-side/server>
#            Require all denied
#        </Directory>
sudo apachectl configtest
sudo systemctl reload httpd

# 6. SELinux boolean (one-time; almost certainly already on from Ollama).
sudo setsebool -P httpd_can_network_connect 1

# 7. One-time: assign stable bar IDs to every bar in data/presidents/*.json.
#    Idempotent — only writes files that have bars missing an `id`. Re-run
#    after authoring new bars (or let the future suggestion processor call
#    it). Commit the resulting JSON changes so production has the ids.
python3 server/backfill_bar_ids.py
```

Smoke test:

```bash
curl -ik -X POST https://localhost/api/suggest \
     -H 'Host: frontendneeded.com' \
     -H 'Origin: https://frontendneeded.com' \
     -H 'Content-Type: application/json' \
     -d '{"president":"Test","event":"smoke test"}'
# Expect: HTTP/1.1 200 OK, body {"ok":true}, embed in Discord, row in DB.

# Pick a real bar id from data/presidents/biden.json (the `id` field)
# before running these — the server rejects unknown-format ids:
curl -ik -X POST https://localhost/api/rate \
     -H 'Host: frontendneeded.com' \
     -H 'Origin: https://frontendneeded.com' \
     -H 'Content-Type: application/json' \
     -d '{"president":"biden","bar_id":"AAAAAAAAAA","rating":7}'
# Expect: 200 {"ok":true} (row in ratings table) — or 400 if bar_id is
# not in the alphabet [23456789A-HJ-NP-Z].

curl -ik https://localhost/api/ratings/biden \
     -H 'Host: frontendneeded.com'
# Expect: 200 {} early on; once 5+ non-quarantined votes exist for a bar,
# its entry appears as {"<bar_id>":{"avg":7.4,"count":12}}.
```

---

## Day-to-day operations

### Rotate the Discord webhook (suspected leak/abuse)

1. In Discord: Channel → Integrations → Webhooks → delete the old one,
   create a new one, copy the new URL.
2. On Fedora:
   ```bash
   sudoedit /etc/preside-by-side/config.env       # paste new URL
   sudo systemctl restart preside-by-side-suggest
   ```

No code change, no deploy, no git commit. The leaked URL is dead the moment
you delete it in Discord — anyone who scraped it can no longer post.

### Set up or rotate the alerts webhook

Same procedure as the suggestions webhook, but pointed at a *different*
channel (private to you) and stored in `LOG_WEBHOOK_URL`:

```bash
sudoedit /etc/preside-by-side/config.env       # paste LOG_WEBHOOK_URL=...
sudo systemctl restart preside-by-side-suggest
```

You should see a "service starting" embed appear within a second (one per
gunicorn worker — the unit pins `--workers 1` so it'll be exactly one). If
that doesn't show, the URL is wrong or the channel
permissions are off — check `sudo journalctl -u preside-by-side-suggest -n 50`
for a clue. Leaving `LOG_WEBHOOK_URL` blank is supported — the service runs
fine with only journalctl as a sink.

### Inspect the queue

```bash
sudo -u preside sqlite3 /var/lib/preside-by-side/suggestions.db

# Useful queries:
sqlite> SELECT id, received_at, status, president, substr(event,1,40) FROM suggestions ORDER BY id DESC LIMIT 20;
sqlite> SELECT status, COUNT(*) FROM suggestions GROUP BY status;
sqlite> SELECT * FROM suggestions WHERE id = 42;
```

### Inspect the ratings table

```bash
sudo -u preside sqlite3 /var/lib/preside-by-side/suggestions.db

# Per-bar aggregates as the public endpoint sees them (non-quarantined only).
sqlite> SELECT bar_id, ROUND(AVG(rating),1) AS avg, COUNT(*) AS n
   ...> FROM ratings WHERE quarantined=0 AND president='biden'
   ...> GROUP BY bar_id ORDER BY n DESC;

# How many votes are sitting in quarantine and why.
sqlite> SELECT quarantine_reason, COUNT(*) FROM ratings WHERE quarantined=1
   ...> GROUP BY quarantine_reason;

# Spot-check one IP's full history (ip_hash is HMAC-SHA256 truncated to 16 hex chars).
sqlite> SELECT bar_id, rating, write_count, updated_at, quarantined
   ...> FROM ratings WHERE ip_hash='abcdef1234567890' ORDER BY updated_at DESC;

# Manually un-quarantine a batch you've reviewed and believe is legitimate.
sqlite> UPDATE ratings SET quarantined=0, quarantine_reason=NULL
   ...> WHERE bar_id='AAAAAAAAAA' AND quarantine_reason='burst';
```

### Trend-over-time queries (ratings_history)

The `ratings` table only stores each (bar_id, ip_hash)'s *current* value
— a change-of-mind overwrites the row in place. The append-only
`ratings_history` table preserves every accepted write (insert or
update), so you can reconstruct how a bar's average moved over time.

```bash
sudo -u preside sqlite3 /var/lib/preside-by-side/suggestions.db

# Daily average + vote count for one bar, non-quarantined only.
sqlite> SELECT substr(happened_at,1,10) AS day,
   ...>        ROUND(AVG(rating),2) AS avg, COUNT(*) AS n
   ...> FROM ratings_history
   ...> WHERE bar_id='AAAAAAAAAA' AND quarantined=0
   ...> GROUP BY day ORDER BY day;

# Running average for one bar (vote-by-vote drift over time).
sqlite> SELECT happened_at,
   ...>        ROUND(AVG(rating) OVER (ORDER BY happened_at), 2) AS running_avg,
   ...>        COUNT(*) OVER (ORDER BY happened_at) AS n
   ...> FROM ratings_history WHERE bar_id='AAAAAAAAAA' AND quarantined=0
   ...> ORDER BY happened_at;

# How often did one hashed-IP change their mind on a given bar?
sqlite> SELECT happened_at, rating, action FROM ratings_history
   ...> WHERE bar_id='AAAAAAAAAA' AND ip_hash='abcdef1234567890'
   ...> ORDER BY happened_at;
```

Silently-capped writes (third+ within the per-(bar,IP) write window)
don't appear in `ratings_history` — they never affected real state,
so logging them would inflate counts with nothing-happened rows.
Quarantined writes do appear (`quarantined=1`), so a later de-
quarantine pass can retroactively re-include them in your trend math.

`RATING_IP_HASH_SECRET` in `config.env` must be set before the first
production rating, otherwise the service runs on a per-process random
key (the startup WARN in the alerts channel says so) and every restart
shifts the rate-limit buckets. The quiz tickets are signed with a key made
from the same secret: without it each worker signs with its own, so a
ticket given by one worker reads as forged on the other. Generate one with:

```bash
python3 -c 'import secrets; print(secrets.token_hex(32))'
sudoedit /etc/preside-by-side/config.env       # paste into RATING_IP_HASH_SECRET=
sudo systemctl restart preside-by-side-suggest
```

### The exit poll

A quiz with a `poll` in `quizzes.py` offers a few questions about the reader
beside its result. `POST /suggest/quiz/poll` keeps them in `quiz_polls`, one
row per question answered, under the run's id: one poll per finished run, and
none for a run without a result. The table is created when the service
starts, so a deploy needs a restart. Nothing readers answer is sent back to
a page; it is read with `quiz_report.py` and `quiz_stats.py`, which leave out
runs the review set aside.

Whatever is typed under Other must match `_POLL_TEXT_RE` in `suggest.py`: up
to 20 letters, digits, spaces and `. - _ ' / &`, starting with a letter or a
digit. `quiz.js` holds the field to the same rule, so text that breaks it did
not come from the page. It is refused, and the alerts channel gets
`quiz poll tripwire: …` with what was sent and the sender's address, at most
one every ten minutes. Every attempt is in the journal:

```bash
sudo journalctl -u preside-by-side-suggest | grep 'poll tripwire'
```

### Mark a suggestion processed (manual, before the AI consumer exists)

```bash
sudo -u preside sqlite3 /var/lib/preside-by-side/suggestions.db \
    "UPDATE suggestions SET status='added', processed_at=datetime('now'), notes='added to bars' WHERE id=42;"
```

Status lifecycle (advisory, not enforced):
`pending` → `processing` → `reviewed` / `rejected` / `added`

### Tail the service logs

```bash
sudo journalctl -u preside-by-side-suggest -f
```

Look for `INFO queued suggestion #N` on success and
`WARNING discord notify failed for #N` if Discord rejected the embed
(the row is still safely persisted — Discord is best-effort).

### Restart / stop / start

```bash
sudo systemctl restart preside-by-side-suggest
sudo systemctl stop preside-by-side-suggest
sudo systemctl start preside-by-side-suggest
sudo systemctl status preside-by-side-suggest --no-pager
```

### Update the service code

```bash
cd /var/www/frontendneeded.com/preside-by-side
git pull
sudo systemctl restart preside-by-side-suggest
```

If `preside-by-side-suggest.service` itself changed, also:

```bash
sudo cp server/preside-by-side-suggest.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl restart preside-by-side-suggest
```

### Backup the queue

```bash
sudo -u preside sqlite3 /var/lib/preside-by-side/suggestions.db ".backup '/tmp/suggestions-$(date +%F).db'"
```

`.backup` is the safe way to copy a live SQLite DB (no risk of catching it
mid-write). Move the resulting file wherever your backups live.

---

## Troubleshooting

Real issues encountered during the initial deploy, plus likely future ones.
Listed by symptom.

### Form submission "Could not send" in the browser

Open DevTools → Network → click the failed `suggest` request. Look at the
status and response body. Then check the service journal:
`sudo journalctl -u preside-by-side-suggest -n 50`.

Most likely causes:

- **400 `president and event are required`** — JS validation should catch
  this; if it didn't, the request body shape changed. Inspect the request
  payload in DevTools.
- **403 `Forbidden`** — `Origin` header missing or doesn't match
  `ALLOWED_ORIGIN` in `/etc/preside-by-side/config.env`. The config ships
  with both `https://frontendneeded.com` and `https://www.frontendneeded.com`
  enabled; if you've added a new hostname (staging, additional domain),
  add it to `ALLOWED_ORIGIN` (comma-separated, no spaces) and restart the
  service. The journal will print the exact Origin string the browser sent
  on each rejection — that's what to paste into the config.
- **502 / 503** — Apache reached out to `127.0.0.1:8787` and got nothing.
  Check `systemctl status preside-by-side-suggest`. If the service is
  down, restart it. If it's up, check SELinux (see below).

### curl from inside the LAN hangs on the public URL

NAT loopback (hairpin NAT) not supported by the router. The packet leaves
the LAN looking for the public IP and never comes back. This is a router
behavior, not a server bug — anything served at `frontendneeded.com` will
exhibit it.

Workaround for testing from on-LAN:

```bash
curl -ik -X POST https://localhost/api/suggest \
     -H 'Host: frontendneeded.com' \
     -H 'Origin: https://frontendneeded.com' \
     -H 'Content-Type: application/json' \
     -d '{"president":"x","event":"y"}'
```

`-k` skips cert validation (cert is for the public hostname, not localhost),
`Host:` selects the right vhost, `Origin:` passes the service's check.

Real users on the public internet are unaffected.

### `404` response to `/api/suggest` (when it used to work)

Apache isn't matching the `<Location /api/suggest>` block. Confirm it's
still in the vhost file and inside the `<VirtualHost *:443>` braces:

```bash
sudo grep -n -B1 -A4 "/api/suggest\|127.0.0.1:8787" \
    /etc/httpd/conf.d/frontendneeded.com-le-ssl.conf
sudo apachectl configtest
sudo systemctl reload httpd
```

### `503` after a long hang (Apache → service path)

Almost always SELinux blocking httpd from making the outbound connection.

```bash
getsebool httpd_can_network_connect
# If 'off':
sudo setsebool -P httpd_can_network_connect 1
```

Same boolean covers all local ports; setting it once is enough for both
Ollama (`:11434`) and this service (`:8787`).

### Service fails to start

```bash
sudo journalctl -u preside-by-side-suggest --no-pager -n 50
```

Common causes:

- **`DISCORD_WEBHOOK_URL is required`** — `/etc/preside-by-side/config.env`
  isn't readable by the `preside` user. Check perms: should be
  `-rw-r----- root preside`. Fix:
  `sudo chown root:preside /etc/preside-by-side/config.env && sudo chmod 640 /etc/preside-by-side/config.env`
- **`Address already in use`** — something else is on `:8787`. Find it:
  `sudo ss -tlnp | grep 8787`. Either stop that process or change the
  `--bind` arg in the systemd unit's `ExecStart` (and update the Apache
  `ProxyPass` to match). Note: gunicorn binds from the `ExecStart` flag,
  not `LISTEN_HOST`/`LISTEN_PORT` in `config.env` — those vars only
  affect the `python3 suggest.py` dev path.
- **`ModuleNotFoundError: No module named 'flask'` (or `'gunicorn'`)** —
  Python deps not installed system-wide. Re-run
  `sudo dnf install -y python3-flask python3-gunicorn python3-requests`.
- **`gunicorn: command not found`** — same fix; `python3-gunicorn`
  installs the `/usr/bin/gunicorn` binary the unit calls.

### Discord embeds stop appearing but submissions still succeed

Service journal will show `WARNING discord notify failed for #N: ...`.
Submissions are still safe (row is in SQLite); just the notification step
broke. Usually means:

- Webhook URL was deleted/rotated in Discord but not updated in
  `/etc/preside-by-side/config.env`. Update + restart.
- Discord is having an outage. Wait it out; nothing on our end to fix.
- Rate limit hit (very unlikely — Discord allows 30 req/min per webhook,
  and the client cooldown + low traffic make this nearly impossible).

### Spam in the Discord channel

Web-facing endpoint, has a honeypot field + Origin check + length caps,
but a determined attacker who knows the URL and forges Origin can still
POST. Defenses in escalating order:

1. **Rotate the webhook** (see above). Breaks anyone who scraped the old URL.
2. **Tighten `ALLOWED_ORIGIN`** if you've ever loosened it.
3. **Add per-IP rate limiting** to `suggest.py` — simple in-memory dict
   keyed on `request.remote_addr`, reject if more than N in the last minute.
4. **Put a Cloudflare Worker in front** that requires a per-domain secret
   header. Heaviest option; only if the above don't hold.

The on-disk queue is unaffected by Discord spam — even if Discord fills up
with junk, the SQLite rows still get written and the AI consumer can be
tuned to filter quality from there.

---

## Future work

The AI consumer half is not yet built. The schema is ready for it:

```sql
SELECT * FROM suggestions WHERE status = 'pending' ORDER BY id LIMIT 1;
-- ... do source-finding + validation work ...
UPDATE suggestions
   SET status = 'reviewed', processed_at = datetime('now'), notes = ?
 WHERE id = ?;
```

Whoever builds this can run as the same `preside` user (already has DB
write perms) or a separate user with read-only DB access and a separate
mechanism for marking processed.
