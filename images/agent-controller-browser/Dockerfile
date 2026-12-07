# Builds the agent controller browser container image.
# SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6
COPY images/ca/ /usr/local/share/ca-certificates/
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends ca-certificates chromium fonts-liberation && update-ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt CHROMIUM_PATH=/usr/bin/chromium AGENT_BROWSER_NO_VERSION_CHECK=1
WORKDIR /opt/agent
COPY images/shared/upgrade-npm.sh /tmp/upgrade-npm.sh
RUN bash /tmp/upgrade-npm.sh && rm /tmp/upgrade-npm.sh
RUN npm install --no-audit --no-fund agent-browser@0.45.0 pngjs@7.0.0 zod@4.6.7 @browserbasehq/stagehand@4.5.0 playwright-core@1.65.2 && ln -s /opt/agent/node_modules/.bin/agent-browser /usr/local/bin/agent-browser
COPY images/shared/contract.mjs images/shared/compare.mjs images/shared/compose.mjs images/shared/browser-run.mjs images/shared/look-and-feel.mjs images/shared/browser-workflow.mjs images/shared/target-process.mjs images/shared/target-server.mjs images/shared/validator.mjs images/shared/controller.mjs ./
COPY images/shared/legacy-session.mjs images/shared/legacy-session-state.mjs images/shared/interactive-parity.mjs images/shared/legacy-discovery.mjs images/shared/legacy-replay-network.mjs images/shared/rendered-action.mjs ./
COPY images/shared/legacy-discovery-clicks.mjs images/shared/legacy-signin-snapshot.mjs ./
USER 10001:10001
ENV HOME=/tmp
ENTRYPOINT ["node", "/opt/agent/controller.mjs"]
