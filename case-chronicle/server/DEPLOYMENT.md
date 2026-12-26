# The Best Seller

The front page of the Case Chronicle shows one case face out, to the left
of the shelves: the one with the most visits over the last four weeks.
`best_seller.py` counts Apache's access log once a day and writes the
case's folder name to `case-chronicle/best-seller.json`. The page reads
that file. Until the file exists, the page shows the case written into
`index.html`.

## Set it up, once

After a `git pull` that brings this folder:

```bash
sudo cp /var/www/frontendneeded.com/case-chronicle/server/best-seller.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now best-seller.timer
sudo systemctl start best-seller.service
```

The last line makes the first pick instead of waiting for the morning.

## See the counts

```bash
sudo python3 -I /var/www/frontendneeded.com/case-chronicle/server/best_seller.py --show
```

It prints every case's visits and writes nothing. The counts are never in
the public file.

## Pick a case by hand

Stop the timer, then write the file with the case's folder name:

```bash
sudo systemctl disable --now best-seller.timer
echo '{"case": "depp-v-heard"}' | sudo tee /var/www/frontendneeded.com/case-chronicle/best-seller.json
```

`sudo systemctl enable --now best-seller.timer` hands it back to the readers.

## If it looks wrong

- `systemctl list-timers best-seller.timer` says when it last ran and next will.
- `journalctl -u best-seller -n 20` has what it picked each time, or why it couldn't.
- The case has to have a volume on the shelves that opens, or the page
  keeps the one it has.
