#!/usr/bin/env bash
# Validates a committed main snapshot before publishing one release commit.
# SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

case "${1:---dry-run}:$#" in
  --dry-run:0|--dry-run:1) push=false ;;
  --push:1) push=true ;;
  *) printf 'Usage: %s [--dry-run|--push]\n' "${0##*/}" >&2; exit 2 ;;
esac

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo=$(git -C "$script_dir" rev-parse --show-toplevel)
revision=$(git -C "$repo" rev-parse --verify refs/heads/main^{commit})

if "$push"; then
  remote=${PUBLIC_REMOTE:?Set PUBLIC_REMOTE to the public Git URL or a configured remote}
  remote=$(git -C "$repo" remote get-url --push -- "$remote" 2>/dev/null || printf '%s' "$remote")
  case "$remote" in
    https://*|ssh://*|git@*:*) ;;
    *) printf 'PUBLIC_REMOTE must use HTTPS or SSH.\n' >&2; exit 2 ;;
  esac
  branch=${PUBLIC_BRANCH:-main}
  git check-ref-format "refs/heads/$branch"
fi

work=$(mktemp -d)
trap 'rm -rf -- "${work:?}"' EXIT
snapshot="$work/source"
mkdir -- "$snapshot"
bash "$script_dir/public-archive.sh" "$repo" "$revision" | tar -xf - -C "$snapshot"
cd -- "$snapshot"

test -f LICENSE
TF4_PUBLICATION_ROOT="$snapshot" node --experimental-strip-types --test tests/publication-scan.test.ts
"${GITLEAKS_BIN:-gitleaks}" dir --redact --no-banner -- "$snapshot"

git init --quiet --template=
git add -f -- .
tree=$(git write-tree)
node --experimental-strip-types --test tests/license-headers.test.ts
npm ci --ignore-scripts
env -u TF4_DATABASE_URL -u DATABASE_URL -u TF4_LIVE -u TF4_KIND npm test

if ! "$push"; then
  printf 'Dry run: validated %s (tree %s); no remote contacted.\n' "$revision" "$tree"
  exit 0
fi

ref="refs/heads/$branch"
parents=()
if git ls-remote --exit-code --refs -- "$remote" "$ref" > "$work/public-ref"; then
  git fetch --no-tags -- "$remote" "$ref"
  parents=(-p "$(git rev-parse --verify FETCH_HEAD^{commit})")
else
  status=$?
  if (( status != 2 )); then exit "$status"; fi
fi
release=$(git commit-tree "$tree" "${parents[@]}" -m "Publish TF4 source snapshot")
git push -- "$remote" "$release:$ref"
