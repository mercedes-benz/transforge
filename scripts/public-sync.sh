#!/usr/bin/env bash
# Validates a committed main snapshot before publishing one release commit.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

case "${1:---dry-run}:$#" in
  --dry-run:0|--dry-run:1|--dry-run:2) push=false; source_ref=${2:-refs/heads/main} ;;
  --push:1) push=true; source_ref=refs/heads/main ;;
  *) printf 'Usage: %s [--dry-run [revision]|--push]\n' "${0##*/}" >&2; exit 2 ;;
esac

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo=$(git -C "$script_dir" rev-parse --show-toplevel)
revision=$(git -C "$repo" rev-parse --verify --end-of-options "$source_ref^{commit}")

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
internal="$work/internal"
mkdir -- "$snapshot" "$internal"
git init --quiet --template= "$internal"
git -C "$internal" fetch --quiet --depth=1 --no-tags -- "$repo" "$revision"
git -C "$internal" switch --quiet --detach FETCH_HEAD
(
  cd -- "$internal"
  npm ci --ignore-scripts
  env -u TF4_PUBLICATION_ROOT -u TF4_DATABASE_URL -u DATABASE_URL -u TF4_LIVE -u TF4_KIND npm test
)
bash "$script_dir/public-archive.sh" "$repo" "$revision" | tar -xf - -C "$snapshot"
cd -- "$snapshot"

test -f LICENSE
test -f THIRD-PARTY-NOTICES.md
test -f THIRD-PARTY-LICENSES.md
TF4_PUBLICATION_ROOT="$snapshot" node --experimental-strip-types --test "$internal/tests/publication-scan.test.ts"
"${GITLEAKS_BIN:-gitleaks}" dir --redact --no-banner -- "$snapshot"

git init --quiet --template=
git add -f -- .
tree=$(git write-tree)
node --experimental-strip-types --test "$internal/tests/license-headers.test.ts"
cmp -- package.json "$internal/package.json"
cmp -- package-lock.json "$internal/package-lock.json"
ln -s -- "$internal/node_modules" node_modules
npm run typecheck
npm run lint
unlink node_modules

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
