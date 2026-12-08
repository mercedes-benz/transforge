#!/usr/bin/env bash
# Writes the filtered archive for a committed source tree.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

repo=$1
revision=$(git -C "$repo" rev-parse --verify --end-of-options "$2^{commit}")
patterns=(
  LICENSE.md LICENSES/LicenseRef-MB-ISL-1.0.txt .publicignore
  .devin-handoff.md 'ops/**' 'docs/HANDOFF-*.md' docs/IMAGE-SCANS.md
  docs/ui/tf3-extraction-spec.md docs/ui/tf3-live-ux-audit-plan.md
  'docs/parity-reports/ar[l]*' 'projects/ar[l]*'
  '**/test/**' '**/tests/**' '**/__tests__/**' '**/testdata/**'
  '**/fixture/**' '**/fixtures/**' '**/__fixtures__/**' '**/*.test.*' '**/*.spec.*'
  'infra/aks/*.env' '**/*.tfvars' '**/*.tfvars.json'
)
if git -C "$repo" cat-file -e "$revision:.publicignore" 2>/dev/null; then
  ignore=$(git -C "$repo" show "$revision:.publicignore")
  while IFS= read -r pattern; do
    pattern=${pattern%$'\r'}
    case "$pattern" in
      ''|\#*) continue ;;
      /*|\!*|:*)
        printf 'Invalid .publicignore pattern: %s\n' "$pattern" >&2
        exit 2 ;;
    esac
    patterns+=("${pattern%/}")
  done <<< "$ignore"
fi
paths=(.)
for pattern in "${patterns[@]}"; do
  paths+=(":(top,exclude,glob)$pattern")
done
git -C "$repo" archive --format=tar "$revision" -- "${paths[@]}"
