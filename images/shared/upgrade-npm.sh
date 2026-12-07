#!/usr/bin/env bash
# Upgrades the npm CLI and patches its bundled tar copies.
# SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

patched=$(mktemp -d)
trap 'rm -rf -- "${patched:?}"' EXIT
npm install --global --ignore-scripts --no-audit --no-fund npm@12.2.3
npm install --prefix "$patched" --ignore-scripts --no-audit --no-fund tar@7.5.24
[[ -f "$patched/node_modules/tar/package.json" ]]

root=$(npm root --global)/npm/node_modules
while IFS= read -r -d '' bundled; do
  rm -rf -- "${bundled:?}"
  cp -a -- "$patched/node_modules/tar" "$bundled"
done < <(find "$root" -type d -path '*/node_modules/tar' -prune -print0)

npm --version
rm -rf -- "${HOME:?}/.npm/_cacache"
