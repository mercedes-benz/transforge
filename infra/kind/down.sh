#!/usr/bin/env bash
# Implements down.
# SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -euo pipefail
kind delete cluster --name tf4
