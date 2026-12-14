# Builds the agent claude container image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM node:22.18.0-slim@sha256:752ea8a2f758c34002a0461bd9f1cee4f9a3c36d48494586f60ffce1fc708e0e
COPY images/ca/ /usr/local/share/ca-certificates/
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && update-ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install -g --no-audit --no-fund @anthropic-ai/claude-code@2.1.337
ENV HOME=/tmp NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
WORKDIR /opt/agent
COPY images/shared/contract.mjs images/shared/context-manifest.mjs images/shared/claude.mjs ./
USER 10001:10001
ENTRYPOINT ["node", "/opt/agent/claude.mjs"]
