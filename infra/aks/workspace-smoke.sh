#!/usr/bin/env bash
# Verifies executable input and output transfer via the AKS AgentRun composition.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
IFS=$'\n\t'

smoke_agent_workspace() {
  local fake=${TF4_FAKE_IMAGE:-} stage=${TF4_WORKSPACE_STAGE_IMAGE:-}
  [[ "$fake" =~ ^"$registry.azurecr.io/transforge4/agent-fake"@sha256:[a-f0-9]{64}$ ]] ||
    die "Set TF4_FAKE_IMAGE to the pinned TF4 fake image."
  [[ "$stage" =~ ^"$registry.azurecr.io/transforge4/runtime"@sha256:[a-f0-9]{64}$ ]] ||
    die "Set TF4_WORKSPACE_STAGE_IMAGE to the pinned TF4 workspace stage image."
  node infra/aks/render-agent-workspaces.mjs "$stage" | k apply --server-side -f -
  k create configmap agentrun-aks-workspace --from-file=infra/aks/agent-workspace.mjs --dry-run=client -o yaml |
    k apply --server-side -f -
  local name="tf4-workspace-smoke-$(date +%s)" transfer="$work/transfer" fixture="$work/fixture"
  mkdir -p "$transfer"/{input,output} "$fixture"
  printf '%s\n' '{"kind":"aks-posix-smoke"}' >"$transfer/input/task.json"
  printf '%s\n' '#!/bin/sh' 'printf "%s\n" "executable workspace verified"' >"$fixture/probe.sh"
  chmod 750 "$fixture/probe.sh"
  tar -cf "$transfer/workspace.tar" -C "$fixture" .
  printf '%s\n' 'import { execFileSync } from "node:child_process";' \
    'export default ({workspace}) => execFileSync(workspace + "/probe.sh", {encoding:"utf8"}).trim();' \
    >"$transfer/input/fake-script.mjs"
  tar -cf - -C "$transfer" . | k exec -i deployment/console -- sh -ec \
    'mkdir -p "/tf4-runs/$1"; tar -xf - -C "/tf4-runs/$1"' sh "$name"
  printf 'apiVersion: tf4.transforge.io/v1alpha1\nkind: AgentRun\nmetadata: {name: %s}\nspec:\n  crossplane:\n    compositionRef: {name: agentrun-aks-workspace}\n  runtime: fake\n  image: %s\n  runDir: %s\n  timeoutSeconds: 120\n  rawTokenBudget: 1000\n' \
    "$name" "$fake" "$name" | k create -f -
  k wait --for=create "job/$name-job" --timeout=120s
  k wait --for=condition=Complete "job/$name-job" --timeout=150s
  k exec deployment/console -- node -e '
    const fs=require("node:fs");
    const base="/tf4-runs/"+process.argv[1];
    const result=JSON.parse(fs.readFileSync(base+"/output/result.json","utf8"));
    if (result.status!=="completed" || result.summary!=="executable workspace verified" ||
        !fs.existsSync(base+"/workspace.result.tar")) process.exit(1);
    console.log(result.summary);
  ' "$name"
}
