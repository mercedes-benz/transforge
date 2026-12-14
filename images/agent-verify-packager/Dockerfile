# Builds the agent verify packager container image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM golang:1.27.4-trixie@sha256:0265811751813d84b20ece57dc7af6c2f9832595c5e8dc3d138f05aca9f9bf28 AS assets
ENV GOTOOLCHAIN=local CGO_ENABLED=0 GOBIN=/out
# The second base is mcr.microsoft.com/dotnet/aspnet:10.0.16-noble for linux/amd64.
RUN go install -trimpath github.com/regclient/regclient/cmd/regctl@v0.12.0 \
 && /out/regctl image copy eclipse-temurin@sha256:aefbdc418c9bc16e06e91394d74dfd3bb2084a59b9e6c0f4e2a87beff5d5cc0e ocidir:///base:jre \
 && /out/regctl image copy mcr.microsoft.com/dotnet/aspnet@sha256:f0dc895284a838b8b097657afb60a5daa7432b988f9e9aa173d01b4a672e18b5 ocidir:///base:aspnet \
 && chmod -R a+rX /base
FROM debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
COPY --from=assets /out/regctl /usr/local/bin/regctl
COPY --from=assets /base /base
USER 10001:10001
