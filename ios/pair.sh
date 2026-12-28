#!/bin/bash
# Keep the credential out of the application bundle and command line.
set -eu
host=${GLEAM_HOST:-$(cat "$(dirname "$0")/.gleam-host" 2>/dev/null || true)}
: "${host:?Set GLEAM_HOST to the private SSH host for this development install}"
origin=${GLEAM_SERVER:-https://$(ssh -o BatchMode=yes "$host" 'tailscale status --json' | node -pe "JSON.parse(require('fs').readFileSync(0)).Self.DNSName.replace(/\\.$/,'')"):8443}
token=$(ssh -o BatchMode=yes "$host" 'cat ~/.gleam-mobile/token')
[[ "$origin" == https://* && ${#token} -ge 32 ]] || exit 1
case "$1" in
simulator)
  SIMCTL_CHILD_GLEAM_SERVER="$origin" SIMCTL_CHILD_GLEAM_TOKEN="$token" xcrun simctl launch --terminate-running-process "$2" tech.nakazawa.gleam ;;
device)
  key=$(base64 < "$HOME/.gleam-mobile/phone.key")
  DEVICECTL_CHILD_GLEAM_PHONE_KEY="$key" DEVICECTL_CHILD_GLEAM_SERVER="$origin" DEVICECTL_CHILD_GLEAM_TOKEN="$token" xcrun devicectl device process launch --device "$2" --terminate-existing tech.nakazawa.gleam ;;
*) echo 'Specify simulator or device and the device identifier.' >&2;exit 1 ;;
esac
