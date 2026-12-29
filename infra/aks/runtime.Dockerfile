# Builds the runtime container image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS kubectl
WORKDIR /src
COPY infra/aks/kubectl/ ./
ENV GOTOOLCHAIN=local
RUN CGO_ENABLED=0 go build -mod=readonly -trimpath \
    -ldflags="-s -w -X k8s.io/component-base/version.gitVersion=v1.37.3+tf4 -X k8s.io/component-base/version.gitMajor=1 -X k8s.io/component-base/version.gitMinor=37" \
    -o /out/kubectl .
FROM golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS verifier-tools
ENV GOTOOLCHAIN=local CGO_ENABLED=0 GOBIN=/out
RUN go install -trimpath github.com/regclient/regclient/cmd/regctl@v0.12.0
RUN go install -trimpath github.com/sigstore/cosign/v3/cmd/cosign@v3.1.7
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS dependencies
WORKDIR /app
COPY images/shared/upgrade-npm.sh /tmp/upgrade-npm.sh
RUN bash /tmp/upgrade-npm.sh && rm /tmp/upgrade-npm.sh
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
RUN apt-get update && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends ca-certificates git libstdc++6 openjdk-21-jdk-headless \
    && rm -rf /var/lib/apt/lists/*
COPY --from=dependencies /usr/local/bin/node /usr/local/bin/node
COPY --from=kubectl /out/kubectl /usr/local/bin/kubectl
COPY --from=verifier-tools /out/regctl /out/cosign /usr/local/bin/
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY modules ./modules
COPY images/shared/look-and-feel.mjs images/shared/enterprise-build.mjs ./images/shared/
COPY images/shared/parity-spider.mjs images/shared/legacy-replay-network.mjs ./images/shared/
COPY images/shared/context-manifest.mjs images/shared/contract.mjs ./images/shared/
COPY console ./console
COPY agents ./agents
COPY playbooks ./playbooks
COPY projects ./projects
COPY prompts ./prompts
COPY skills ./skills
RUN chmod -R a+rX /app
USER 1000:1000
RUN printf '%s\n' 'class Smoke {}' | base64 | java --source 17 src/checks/java/SensitiveLogging.java
ENTRYPOINT ["node", "--import", "tsx"]
