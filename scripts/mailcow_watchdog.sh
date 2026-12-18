#!/bin/bash
# Mailcow watchdog — guards the 2026-12-04 failure mode: nine mailcow
# containers exited 126 inside unprivileged LXC 320 because runc could not
# open /dev/null ("failed to start shim: open /dev/null: permission denied").
# Docker's own restart policy is `always`, but the restart backoff gave up and
# SMTP/IMAP/web stayed down for ~13 hours without anything on the host
# noticing. This script notices.
#
#   probe ok                      -> reset counter, exit
#   1 failed probe                -> wait (a single hiccup is not an outage)
#   2 failed probes               -> `docker compose up -d` in the LXC
#   3+ failed probes              -> reboot LXC 320 (at most once per 30 min)
#
# TARGET_URL / CT / DRY_RUN exist so the failure path can be exercised without
# touching the live mail server.
set -u
LOG=/var/log/mailcow-watchdog.log
STATE=/run/mailcow-watchdog.fails
REBOOT_STAMP=/run/mailcow-watchdog.reboot
CT=${CT:-320}
TARGET_URL=${TARGET_URL:-https://10.0.0.70/}
DRY_RUN=${DRY_RUN:-0}

log() { echo "$(date -Is) $*" >>"$LOG"; }

code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 8 "$TARGET_URL" 2>/dev/null || true)
if [ "$code" = "200" ]; then
  if [ -f "$STATE" ]; then
    log "healthy again (https 200) after $(cat "$STATE") failed probes"
    rm -f "$STATE"
  fi
  exit 0
fi

fails=$(( $(cat "$STATE" 2>/dev/null || echo 0) + 1 ))
echo "$fails" >"$STATE"
log "probe failed (http=${code:-000}) consecutive=$fails"
[ "$fails" -lt 2 ] && exit 0

if [ "$fails" -eq 2 ]; then
  log "action: docker compose up -d in LXC $CT"
  [ "$DRY_RUN" = "1" ] && exit 0
  pct exec "$CT" -- sh -c 'cd /opt/mailcow-dockerized && docker compose up -d' >>"$LOG" 2>&1
  exit 0
fi

now=$(date +%s)
last=$(cat "$REBOOT_STAMP" 2>/dev/null || echo 0)
if [ $(( now - last )) -gt 1800 ]; then
  log "action: containers will not start — rebooting LXC $CT"
  [ "$DRY_RUN" = "1" ] && exit 0
  echo "$now" >"$REBOOT_STAMP"
  pct reboot "$CT" >>"$LOG" 2>&1
else
  log "already rebooted $(( now - last ))s ago — waiting, not looping"
fi
exit 0
