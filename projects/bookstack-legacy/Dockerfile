# Builds the pinned BookStack revision as an unmodified legacy parity reference with its compiled frontend assets.
# Build context: a `git archive` of the pinned BookStack commit; this Dockerfile is the only added file.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS assets
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run production && test -s public/dist/styles.css && test -s public/dist/app.js

FROM composer@sha256:b09bccd91a78fe8a9ab4b33d707b862e8fe54fec17782e32683ad2a69c46867d AS composer

FROM ubuntu@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391
RUN apt-get update && apt-get install -y --no-install-recommends \
    libc-bin=2.39-0ubuntu8.13 libc6=2.39-0ubuntu8.13 \
    ca-certificates php8.3-cli php8.3-bcmath php8.3-curl php8.3-gd php8.3-ldap php8.3-mbstring \
    php8.3-mysql php8.3-xml php8.3-zip unzip && rm -rf /var/lib/apt/lists/*
COPY --from=composer /usr/bin/composer /usr/local/bin/composer
WORKDIR /opt/bookstack
COPY --chown=10001:999 . .
COPY --from=assets --chown=10001:999 /src/public/dist ./public/dist
RUN rm -f Dockerfile && install -d -o 10001 -g 999 vendor
USER 10001:999
ENV HOME=/tmp COMPOSER_HOME=/tmp/composer
RUN composer install --no-dev --prefer-dist --no-interaction --no-progress --optimize-autoloader && rm -rf /tmp/composer
EXPOSE 8080
WORKDIR /opt/bookstack/public
CMD ["php", "-S", "0.0.0.0:8080", "/opt/bookstack/vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php"]
