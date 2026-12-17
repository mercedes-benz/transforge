#!/usr/bin/env bash
# Exports a version 1 sanitized seed export from the running petclinic legacy reference database.
# Usage: export-baseline.sh <kube-context> <source-commit>  > export.json
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'
context=${1:?kube context}
commit=${2:?source commit}
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "Expected a full source commit." >&2; exit 2; }
namespace=tf4-petclinic-baseline
pod=$(kubectl --context "$context" -n "$namespace" get pods -l app=petclinic-legacy -o jsonpath='{.items[0].metadata.name}')
tables=(vets specialties vet_specialties types owners pets visits)
query="SELECT json_build_object('version', 1, 'sourceCommit', '$commit', 'tables', json_build_array("
for i in "${!tables[@]}"; do
  table=${tables[$i]}
  [[ $i -gt 0 ]] && query+=", "
  query+="json_build_object('table', '$table', 'rows', (SELECT coalesce(json_agg(t ORDER BY t), '[]'::json) FROM public.$table t))"
done
query+="));"
kubectl --context "$context" -n "$namespace" exec "$pod" -c postgres -- \
  psql -XAt -h 127.0.0.1 -U petclinic -d petclinic -v ON_ERROR_STOP=1 -c "$query"
