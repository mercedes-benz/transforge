#!/usr/bin/env bash
# Implements down.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
kind delete cluster --name tf4
