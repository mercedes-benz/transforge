# Builds the agent validator browser container image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM maven:3.9.16-eclipse-temurin-21@sha256:99e61abcff91a9b1333463bd8451fb18495d6eba9250ac66a338b518f8278320 AS maven
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6
COPY images/ca/ /usr/local/share/ca-certificates/
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends ca-certificates chromium fonts-liberation openjdk-21-jdk-headless && update-ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=maven /usr/share/maven /usr/share/maven
RUN ln -s /usr/share/maven/bin/mvn /usr/local/bin/mvn
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt CHROMIUM_PATH=/usr/bin/chromium AGENT_BROWSER_NO_VERSION_CHECK=1
WORKDIR /opt/agent
COPY images/shared/upgrade-npm.sh /tmp/upgrade-npm.sh
RUN bash /tmp/upgrade-npm.sh && rm /tmp/upgrade-npm.sh
RUN npm install --no-audit --no-fund agent-browser@0.45.0 pngjs@7.0.0 && ln -s /opt/agent/node_modules/.bin/agent-browser /usr/local/bin/agent-browser
COPY images/shared/contract.mjs images/shared/compare.mjs images/shared/compose.mjs images/shared/browser-run.mjs images/shared/look-and-feel.mjs images/shared/target-process.mjs images/shared/validator.mjs ./
USER 10001:10001
ENV HOME=/tmp
ENTRYPOINT ["node", "/opt/agent/validator.mjs"]
