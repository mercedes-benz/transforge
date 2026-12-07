# Builds the agent verify packager container image.
# SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM maven@sha256:c3c9d3ac4ce8431a3995c0318b8d390f448e693dd4fabc16e9b68d2e1f3d7b46 AS assets
RUN curl -fsSL --max-time 60 https://github.com/regclient/regclient/releases/download/v0.11.1/regctl-linux-amd64 -o /usr/local/bin/regctl \
 && echo 'd3de5d4e1bc4d771a56a835294f597815b67bb6c0c32462a8aa880e2ba831620  /usr/local/bin/regctl' | sha256sum -c \
 && chmod 0755 /usr/local/bin/regctl \
 && regctl image copy eclipse-temurin@sha256:bdb940ff345a6f3d074a84c12923668744b39a7037d886c85a4a7608b7e9ba1b ocidir:///base:jre \
 && chmod -R a+rX /base
FROM node:22.18.0-slim@sha256:752ea8a2f758c34002a0461bd9f1cee4f9a3c36d48494586f60ffce1fc708e0e
COPY --from=assets /usr/local/bin/regctl /usr/local/bin/regctl
COPY --from=assets /base /base
USER 10001:10001
