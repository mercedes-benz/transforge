# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS dependencies
WORKDIR /app
COPY images/shared/upgrade-npm.sh /tmp/upgrade-npm.sh
RUN bash /tmp/upgrade-npm.sh && rm /tmp/upgrade-npm.sh
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends python3=3.13.5-1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=dependencies /usr/local/bin/node /usr/local/bin/node
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY src/config/env.ts ./src/config/
COPY modules/database-connection.ts modules/workload-identity.mjs ./modules/
COPY modules/graph-domain-builder ./modules/graph-domain-builder
COPY modules/salvage-java-decompiler ./modules/salvage-java-decompiler
COPY images/schema-salvage/liquibase.mjs ./images/schema-salvage/liquibase.mjs
USER 1000:1000
ENTRYPOINT ["node", "--import", "tsx", "/app/images/schema-salvage/liquibase.mjs"]
