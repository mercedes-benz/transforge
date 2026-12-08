#!/usr/bin/env bash
# Implements corp ca.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
# Behind a TLS-inspecting proxy the kind node and Crossplane pods do not trust the proxy CA. Capture the
# proxy's intermediate/root certificates (public CA material, not secrets) from a live handshake into infra/kind/ca/.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p ca
echo | openssl s_client -connect xpkg.crossplane.io:443 -servername xpkg.crossplane.io -showcerts 2>/dev/null > ca/handshake.txt
python3 - <<'PY'
import re
text = open("ca/handshake.txt").read()
certs = re.findall(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", text, re.S)
open("ca/corp-ca.pem", "w").write("\n".join(certs[1:]) + "\n")
print(f"captured {max(len(certs) - 1, 0)} CA certificates")
PY
rm ca/handshake.txt
