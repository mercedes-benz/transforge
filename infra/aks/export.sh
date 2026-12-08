#!/usr/bin/env bash
# Implements export.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set +x
set -euo pipefail
IFS=$'\n\t'
umask 077

cd -- "$(dirname -- "$0")/../.."
[[ $# == 1 && "$1" == /* && ! -e "$1" && ! -L "$1" ]] ||
  { printf '%s\n' 'Usage: infra/aks/export.sh /absolute/new/export-directory' >&2; exit 1; }
destination=$1
scanner=${TF4_GITLEAKS:-gitleaks}
command -v "$scanner" >/dev/null || { printf '%s\n' 'Gitleaks is required.' >&2; exit 1; }
work=$(mktemp -d /dev/shm/tf4-export.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
IFS=, read -ra runs <<< "${TF4_MIGRATION_RUN_IDS:-}"
(( ${#runs[@]} )) || { printf '%s\n' 'Set TF4_MIGRATION_RUN_IDS.' >&2; exit 1; }
for name in "${runs[@]}"; do
  [[ "$name" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$ ]] || exit 1
done

docker compose -f infra/compose.yaml exec -T postgres \
  pg_dump -U tf4 -d tf4 -Fc --no-owner --no-privileges >"$work/tf4.dump"
docker compose -f infra/compose.yaml exec -T postgres pg_restore --file=- <"$work/tf4.dump" |
  "$scanner" stdin --redact=100 --no-banner >"$work/db-scan.log" 2>&1 ||
  { printf '%s\n' 'Database gitleaks review failed; no export was saved.' >&2; exit 1; }
printf '%s\n' 'Database gitleaks review: clean'

python3 - "$work/runs" "${runs[@]}" <<'PY'
import os
import pathlib
import re
import shutil
import sys

output = pathlib.Path(sys.argv[1])
blocked = re.compile(
    r'(^\.git$|^\.env|kube.?config|cookie|storage[-_ ]?state|session[-_ ]?storage'
    r'|browser[-_ ]?profile|^user data$|^login data$|^local storage$|^indexeddb$'
    r'|^[0-9]+-legacy-session$'
    r'|credential|secret|\.(pem|key|p12|pfx|log|har|webm|mp4)$)', re.I)
excluded = {".npm", ".cache", "node_modules"}
for run in sys.argv[2:]:
    root = pathlib.Path("runs", run)
    if root.is_symlink() or not root.is_dir():
        sys.exit("Missing run directory.")
    for current, dirs, files in os.walk(root):
        here = pathlib.Path(current)
        relative = here.relative_to(root).parts
        # Frozen source and its staged copies are reconstructed, not transported.
        raw_source = {"source", "enterprise-context"} if not relative else set()
        if len(relative) >= 2 and relative[0] == "agent" and "input" in relative:
            raw_source.add("legacy")
        dirs[:] = [
            name for name in dirs
            if name not in excluded | raw_source and not blocked.search(name) and not (here / name).is_symlink()
        ]
        for name in files:
            origin = here / name
            if name == "agentrun.json" or blocked.search(name) or origin.is_symlink() or not origin.is_file():
                continue
            target = output / run / origin.relative_to(root)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(origin, target)

if any(blocked.search(p.name) for p in output.rglob("*")):
    sys.exit("The cookie/storage-state filename review failed.")
print("Cookie/storage-state filename review: clean")
PY
"$scanner" dir "$work/runs" --redact=100 --no-banner >"$work/runs-scan.log" 2>&1 ||
  { printf '%s\n' 'Run artifact gitleaks review failed; no export was saved.' >&2; exit 1; }
printf '%s\n' 'Run artifact gitleaks review: clean'

(cd -- "$work/runs"; find "${runs[@]}" -type f -print0 | sort -z | xargs -0 sha256sum) >"$work/run-files.sha256"
tar -C "$work/runs" -czf "$work/runs.tar.gz" -- "${runs[@]}"
(cd -- "$work"; sha256sum tf4.dump runs.tar.gz run-files.sha256) >"$work/SHA256SUMS"
mkdir -- "$destination"
mv -- "$work"/{tf4.dump,runs,runs.tar.gz,run-files.sha256,SHA256SUMS} "$destination/"
printf '%s\n' 'Reviewed export saved; keep it private and outside Git.'
