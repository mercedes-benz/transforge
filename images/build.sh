#!/usr/bin/env bash
# Implements build.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
# Builds the agent runtime images and loads them into the kind cluster.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p images/ca && cp infra/kind/ca/corp-ca.pem images/ca/corp-ca.crt 2>/dev/null || touch images/ca/.keep
for runtime in "$@"; do
  docker build -f "images/agent-$runtime/Dockerfile" -t "tf4/agent-$runtime:0.1.0" .
  kind load docker-image "tf4/agent-$runtime:0.1.0" --name tf4
done
