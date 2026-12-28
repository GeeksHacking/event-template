#!/usr/bin/env bash
# Run from the repository root. Only an explicit bootstrap may stage a missing gitlink.
set -euo pipefail
pin=$(git config -f .gitmodules submodule.packages.pin)
[[ $pin =~ ^[0-9a-f]{40}$ ]]
[[ $(git config -f .gitmodules submodule.packages.path) == packages ]]
[[ $(git config -f .gitmodules submodule.packages.url) == https://github.com/GeeksHacking/geekykey-shared.git ]]
entry=$(git ls-files --stage -- packages)
if [[ -z $entry && ${1:-} == bootstrap ]]; then
  [[ ! -e packages && ! -L packages ]] || { echo "Inspect existing packages directory first." >&2; exit 1; }
  git update-index --add --cacheinfo "160000,$pin,packages"
  echo "Restored packages. Review and commit the staged gitlink after verification."
elif [[ $entry != "160000 $pin 0"$'\t'packages ]]; then
  echo "Missing or inconsistent packages gitlink. See README.md before installing." >&2
  exit 1
fi
if [[ ${1:-} == bootstrap ]]; then
  git submodule update --init --recursive -- packages
fi
[[ $(git -C packages rev-parse HEAD) == "$pin" ]]
