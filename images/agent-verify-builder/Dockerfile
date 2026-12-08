# Builds the agent verify builder container image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM maven:3.9.16-eclipse-temurin-21@sha256:99e61abcff91a9b1333463bd8451fb18495d6eba9250ac66a338b518f8278320 AS maven
RUN set -eu; \
    set -- /usr/share/maven/lib/guava-*.jar; \
    test "$#" -eq 1 && test -f "$1"; \
    curl --fail --silent --show-error --location --output /tmp/guava.jar \
      https://maven-central.storage-download.googleapis.com/maven2/com/google/guava/guava/33.7.2-jre/guava-33.7.2-jre.jar; \
    echo 'b530942257fb935f8b2cfaa5f8eb5bd59c555fd8e8d01b8ce98912e077ea606c  /tmp/guava.jar' | sha256sum --check; \
    rm -- "$1"; \
    install -m 644 /tmp/guava.jar /usr/share/maven/lib/guava-33.7.2-jre.jar
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
COPY images/shared/upgrade-npm.sh /tmp/upgrade-npm.sh
COPY images/agent-verify-builder/patch-npm-extractor.mjs /tmp/patch-npm-extractor.mjs
RUN bash /tmp/upgrade-npm.sh 8.1.4 && node /tmp/patch-npm-extractor.mjs \
    && rm /tmp/upgrade-npm.sh /tmp/patch-npm-extractor.mjs
COPY --from=maven /opt/java/openjdk /opt/java/openjdk
COPY --from=maven /usr/share/maven /usr/share/maven
ENV JAVA_HOME=/opt/java/openjdk PATH=/opt/java/openjdk/bin:/usr/share/maven/bin:$PATH
USER 10001:10001
RUN set -eu; \
    npm --version && mvn --version; \
    test_dir=$(mktemp -d); \
    trap 'rm -rf "$test_dir"' EXIT; \
    export npm_config_cache="$test_dir/cache"; \
    cd "$test_dir"; \
    npm install --package-lock-only --save-exact --ignore-scripts --no-audit --no-fund typescript@5.7.3; \
    npm ci --ignore-scripts --no-audit --no-fund; \
    npm ci --offline --ignore-scripts --no-audit --no-fund; \
    test "$(node node_modules/typescript/bin/tsc --version)" = "Version 5.7.3"
