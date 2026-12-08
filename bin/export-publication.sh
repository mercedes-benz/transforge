#!/usr/bin/env bash
# Exports a committed source snapshot only if its contents pass the reference scan.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

if [[ $# != 1 || $1 != *.tar.gz ]]; then
  printf 'Usage: %s /path/to/source.tar.gz\n' "${0##*/}" >&2
  exit 2
fi
repo=$(git -C "$(dirname -- "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
output=$1
work=$(mktemp -d -- "$(dirname -- "$output")/.publication.XXXXXXXX")
trap 'rm -rf -- "${work:?}"' EXIT
mkdir -- "$work/source"
bash "$repo/scripts/public-archive.sh" "$repo" HEAD | tar -xf - -C "$work/source"
snapshot=$(cd -- "$work/source" && pwd -P)
TF4_PUBLICATION_ROOT="$snapshot" node --experimental-strip-types --test "$snapshot/tests/publication-scan.test.ts"
tar -czf "$work/source.tar.gz" -C "$snapshot" .
ln -T -- "$work/source.tar.gz" "$output"
