#!/usr/bin/env bash
# Model a generated repository containing .gitmodules but no gitlink.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
git init -q "$fixture"
cp "$root/.gitmodules" "$fixture/"
cd "$fixture"
git add .gitmodules
git config submodule.packages.url "$root/packages"
if bash "$root/scripts/shared.sh" 2>/dev/null; then
  echo "CI accepted a missing gitlink" >&2
  exit 1
fi
# Only the disposable clone may use the already checked-out local source.
GIT_ALLOW_PROTOCOL=file bash "$root/scripts/shared.sh" bootstrap
[[ $(git rev-parse :packages) == "$(git -C "$root" rev-parse HEAD:packages)" ]]
before=$(git write-tree)
bash "$root/scripts/shared.sh" bootstrap
[[ $(git write-tree) == "$before" ]]
git config -f .gitmodules submodule.packages.pin 0000000000000000000000000000000000000000
if bash "$root/scripts/shared.sh" bootstrap 2>/dev/null; then
  echo "Bootstrap accepted a conflicting pin" >&2
  exit 1
fi
[[ $(git write-tree) == "$before" ]]
