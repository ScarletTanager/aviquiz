#!/bin/sh
# Run as root from a committed checkout/sanitized deployment payload on the droplet.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run this installer as root.' >&2; exit 1; }
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
revision=${1:?Supply the full committed Git SHA}
case "$revision" in *[!0-9a-f]*|'') echo 'Invalid source revision' >&2; exit 1;; esac
[ "${#revision}" = 40 ] || exit 1
install -d -m 0755 "/opt/aviquiz-maintenance/$revision"
install -m 0644 "$root/server/remote-metrics-maintenance.mjs" "/opt/aviquiz-maintenance/$revision/remote-metrics-maintenance.mjs"
for name in aviquiz-metrics-cleanup aviquiz-staging-metrics-cleanup; do
 install -m 0644 "$root/deploy/$name.service" "/etc/systemd/system/$name.service"
 install -m 0644 "$root/deploy/$name.timer" "/etc/systemd/system/$name.timer"
done
ln -sfn "$revision" /opt/aviquiz-maintenance/current.next
mv -Tf /opt/aviquiz-maintenance/current.next /opt/aviquiz-maintenance/current
systemd-analyze verify /etc/systemd/system/aviquiz-metrics-cleanup.service /etc/systemd/system/aviquiz-metrics-cleanup.timer /etc/systemd/system/aviquiz-staging-metrics-cleanup.service /etc/systemd/system/aviquiz-staging-metrics-cleanup.timer
systemctl daemon-reload
# Activation is separate: verify protected staging config and deployed endpoint first.
echo "Installed metrics cleanup units from $revision; timers not started by installer."
