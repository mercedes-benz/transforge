# Builds the agent codex container image.
# SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6
# Corporate TLS-inspecting proxies: images/ca/corp-ca.pem (gitignored, from infra/kind/corp-ca.sh) is trusted when present.
COPY images/ca/ /usr/local/share/ca-certificates/
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends ca-certificates git && update-ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
COPY images/shared/upgrade-npm.sh /tmp/upgrade-npm.sh
RUN bash /tmp/upgrade-npm.sh && rm /tmp/upgrade-npm.sh
RUN npm install -g --no-audit --no-fund @openai/codex@0.174.0
WORKDIR /opt/agent
COPY images/shared/contract.mjs images/shared/codex.mjs images/shared/codex-telemetry.mjs ./
USER 10001:10001
ENV HOME=/tmp
ENTRYPOINT ["node", "/opt/agent/codex.mjs"]
