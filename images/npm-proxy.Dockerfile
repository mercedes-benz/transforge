# Builds the patched Verdaccio image for the optional AKS npm proxy.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM verdaccio/verdaccio:6.11.4@sha256:12aa308710fae79576f9901bdcf5caf06dcb2abee52f6d6a25c2ee98fff32614
USER root
RUN set -eu; \
    apk upgrade --no-cache; \
    patched="$(mktemp -d)"; \
    npm install --prefix "$patched" --cache "$patched/cache" --ignore-scripts --no-audit --no-fund tar@8.0.2; \
    bundled="$(npm root --global)/npm/node_modules/tar"; \
    test -f "$bundled/package.json"; \
    test -f "$patched/node_modules/tar/package.json"; \
    rm -rf -- "${bundled:?}"; \
    cp -a "$patched/node_modules/tar" "$bundled"; \
    rm -rf -- "${patched:?}"
USER 10001:10001
RUN verdaccio --version
