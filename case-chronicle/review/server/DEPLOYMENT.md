# Case Chronicle review: setup and runbook

The dev version of a case's pages, for the site's owner. Signed in, each page
comes up as it is on the site right now, with the suggestions for it drawn
on, and each one can be approved, reworded or passed over. Signed out, every
address here sends the visitor to the Restricted Section.

```
Browser ──/case-chronicle/review/──> Apache ──proxy──> review.py (Flask, gunicorn)
                                      :443             127.0.0.1:8793
                                                            │ reads
              ┌─────────────────────────────────────────────┼──────────────────────┐
              ▼                                             ▼                      ▼
   the live pages, in this checkout      suggestions/<case>.json      db/review.db (reads and writes)
                                         in /var/lib/chronicle-review/
```

- **The pages are never copied.** Each time one is opened, `marks.py` finds
  every suggestion's words in the live file and wraps them in a mark. If the
  page changes, the marks move with it.
- **Approving changes nothing on the site.** It is written down here. The
  change is made in the repo and deployed like any other, and once the page
  says the new words the suggestion shows as "On the page" by itself. If the
  words it was about have become something else, it shows as "Needs another
  look".
- **Signing in** is one password, asked for in the Restricted Section. It
  sets a cookie (`cc_review`) that only these addresses receive: HttpOnly,
  Secure, SameSite=Strict, gone when the browser closes, and no good after
  twelve hours with nothing happening. Five wrong passwords from one address,
  or thirty from everyone, lock sign-in for fifteen minutes.
- **Saving** needs that cookie, a token written into the page, and a request
  from the site itself. Every change is also kept in a log, in order.

## What is not in the repo

The repo is public, so these stay out of it:

| Path on the server | Owner, mode | Contents |
|---|---|---|
| `/etc/chronicle-review/config.env` | `root:ccreview` 0640 | The password's hash and the cookie key |
| `/var/lib/chronicle-review/suggestions/` | you`:ccreview` 2750 | One JSON file of suggestions for each case |
| `/var/lib/chronicle-review/db/review.db` | `ccreview:`you 0640 | What has been approved, reworded and passed |

## First-time setup

On the server, once `git pull` has brought this folder in:

```bash
sudo bash /var/www/frontendneeded.com/case-chronicle/review/server/setup.sh
```

It says each step as it does it, asks for a password once, and is safe to run
again. By hand, it is:

1. A system user, `ccreview`, that can't log in.
2. The two folders above. Each side can read what the other writes: you put
   the suggestions there and the service reads them, the service writes the
   approvals and you can read them.
3. `config.env` from `config.env.example`, with a new cookie key and the hash
   of the password you type.
4. `chronicle-review.service` into `/etc/systemd/system/`, started and set to
   start with the machine.
5. `apache-snippet.conf` as `/etc/httpd/conf.d/chronicle-review.inc`, and one
   `Include` line for it inside the site's `<VirtualHost *:443>`. The old file
   is copied first, and put back if Apache doesn't accept the new one.
6. A request like a visitor's, which should be sent to the Restricted Section.

The suggestions come over from the Mac afterward.

## Day to day

```bash
# After a pull that changes review.py or marks.py (pages need nothing)
sudo systemctl restart chronicle-review

# Its log, sign-ins included
sudo journalctl -u chronicle-review -e

# What is approved and not on the pages yet, and what no longer matches them
cd /var/www/frontendneeded.com/case-chronicle/review/server
python3 -B review.py picks doe-v-bonnell
python3 -B review.py check
```

**A new password:** run this, then restart the service.

```bash
sudo python3 -B review.py write-config /etc/chronicle-review/config.env
```

**Sign every browser out:** empty the `REVIEW_SECRET_KEY=` line in the config,
run the command above, and restart.

**Back it up:** the approvals are the only thing here that exists nowhere else.

```bash
sqlite3 -readonly /var/lib/chronicle-review/db/review.db ".backup $HOME/review-$(date +%F).db"
```

**Take it away again:** delete the `Include` line, reload httpd, and
`sudo systemctl disable --now chronicle-review`. The letters in the Restricted
Section will still come loose, and the sign-in will say it isn't answering.

## Trying it on the Mac

```bash
status-station/server/.venv/bin/python case-chronicle/review/server/review.py dev
```

That serves the whole site and this service on http://localhost:8793/ (also
the `review-dev` entry in `.claude/launch.json`). The password is `dev`, and
the suggestions and approvals are the ones in `~/fen-review/`.
