#!/usr/bin/env bash
# First-time setup for the review service, on the server:
#
#     sudo bash /var/www/frontendneeded.com/case-chronicle/review/server/setup.sh
#
# Safe to run again. What is already there is left alone, apart from the
# service and Apache lines, which are brought up to date with the repo.
# DEPLOYMENT.md says the same steps in words.
set -euo pipefail

if [[ $EUID -ne 0 || -z ${SUDO_USER:-} || $SUDO_USER == root ]]; then
    echo "Run it from your own account with sudo:  sudo bash $0"
    exit 1
fi

# (Bash keeps LINES and COLUMNS for itself and sets them to the window's size
# as it goes, so neither can be the name of anything here.)
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
YOUR_GROUP=$(id -gn "$SUDO_USER")
CONF=/etc/chronicle-review
DATA=/var/lib/chronicle-review
SITE=/etc/httpd/conf.d/frontendneeded.com-le-ssl.conf
APACHE_LINES=/etc/httpd/conf.d/chronicle-review.inc
step() { printf '\n%s\n' "$1"; }

step "1. A system user for the service to run as. It can't log in."
id ccreview &>/dev/null || useradd --system --no-create-home --shell /sbin/nologin ccreview

step "2. Its folders: $CONF for the config, $DATA for the suggestions and approvals."
install -d -m 755 "$CONF" "$DATA"
# You write the suggestions and the service reads them; the service writes
# the approvals and you read them. Nobody else can open either.
install -d -o "$SUDO_USER" -g ccreview -m 2750 "$DATA/suggestions"
install -d -o ccreview -g "$YOUR_GROUP" -m 2750 "$DATA/db"

step "3. The password. Only a hash of it is kept, in $CONF/config.env."
if [[ -s $CONF/config.env ]]; then
    echo "   Already set, so left as it is."
else
    python3 -B "$HERE/review.py" write-config "$CONF/config.env"
fi
chown root:ccreview "$CONF/config.env"
chmod 640 "$CONF/config.env"

step "4. The service: installed, started, and set to start with the machine."
install -m 644 "$HERE/chronicle-review.service" /etc/systemd/system/chronicle-review.service
systemctl daemon-reload
systemctl enable --quiet chronicle-review
systemctl restart chronicle-review
sleep 2
if ! systemctl is-active --quiet chronicle-review; then
    echo "   It didn't start. Its last lines:"
    journalctl -u chronicle-review -n 20 --no-pager
    exit 1
fi

step "5. Apache: send /case-chronicle/review/ to the service."
install -m 644 "$HERE/apache-snippet.conf" "$APACHE_LINES"
if ! grep -qF "$APACHE_LINES" "$SITE"; then
    if [[ $(grep -c '^[[:space:]]*</VirtualHost>' "$SITE") -ne 1 ]]; then
        echo "   $SITE isn't laid out as expected, so it wasn't touched."
        echo "   Add this line inside its <VirtualHost *:443>, then reload httpd:"
        echo "       Include $APACHE_LINES"
        exit 1
    fi
    BACKUP="$SITE.bak-$(date +%F-%H%M%S)"
    cp -p "$SITE" "$BACKUP"
    echo "   One line added to $SITE. The old copy is $BACKUP"
    sed -i "s|^[[:space:]]*</VirtualHost>|    # Case Chronicle review (case-chronicle/review/server/setup.sh)\n    Include $APACHE_LINES\n&|" "$SITE"
fi
if ! apachectl configtest 2>&1 | tail -1 | grep -q 'Syntax OK'; then
    echo "   Apache doesn't like the result, so it wasn't loaded:"
    apachectl configtest || true
    if [[ -n ${BACKUP:-} ]]; then cp -p "$BACKUP" "$SITE"; echo "   The old copy is back in place."; fi
    exit 1
fi
systemctl reload httpd

step "6. Asking for it the way a visitor would:"
GOT=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --resolve frontendneeded.com:443:127.0.0.1 https://frontendneeded.com/case-chronicle/review/ || true)
echo "   $GOT"
if [[ $GOT == "302 https://frontendneeded.com/case-chronicle/restricted-section/" ]]; then
    printf '\nAll set. Anyone not signed in is sent to the Restricted Section.\n'
    ls "$DATA"/suggestions/*.json &>/dev/null || echo "There are no suggestions here yet: they come over from the Mac."
else
    printf '\nThat should have been a 302 to /case-chronicle/restricted-section/.\n'
    echo "The service's log:  sudo journalctl -u chronicle-review -n 30 --no-pager"
    exit 1
fi
