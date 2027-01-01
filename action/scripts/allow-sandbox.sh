#!/usr/bin/env bash
# Lets Playwright's Chromium use its sandbox on Ubuntu 23.10 and later, where AppArmor allows
# unprivileged user namespaces only to programs with a profile that says so. The profile covers the
# browser executables in Playwright's cache; the system-wide restriction stays on. The profile is
# permanent: on a self-hosted machine, remove /etc/apparmor.d/agentic-web-check-chromium to undo.
# Does nothing where the restriction does not exist. Needs sudo.
set -euo pipefail

restriction=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
if [ ! -r "$restriction" ] || [ "$(cat "$restriction")" != 1 ]; then
  exit 0
fi
cache="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"
case "$cache" in
  /*) ;;
  *) echo "allow-sandbox: browser path is not absolute, no AppArmor profile added: $cache" >&2; exit 0 ;;
esac
case "$cache" in
  *[!A-Za-z0-9_./-]*) echo "allow-sandbox: unexpected character in browser path: $cache" >&2; exit 1 ;;
esac
if ! sudo -n true 2>/dev/null; then
  echo "allow-sandbox: no passwordless sudo, no AppArmor profile added" >&2
  exit 0
fi
sudo tee /etc/apparmor.d/agentic-web-check-chromium >/dev/null <<EOF
abi <abi/4.0>,
include <tunables/global>

profile agentic-web-check-chromium $cache/chromium*/*/{chrome,chrome-headless-shell,headless_shell} flags=(unconfined) {
  userns,
}
EOF
sudo apparmor_parser -r /etc/apparmor.d/agentic-web-check-chromium
echo "allow-sandbox: AppArmor profile loaded for the browsers under $cache"
