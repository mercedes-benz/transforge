# Builds the postgres container image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM postgres:16.4@sha256:e62fbf9d3e2b49816a32c400ed2dba83e3b361e6833e624024309c35d334b412 AS extensions
RUN rm -f /etc/apt/sources.list.d/pgdg.list && apt-get update \
    && apt-get install -y --no-install-recommends build-essential bison flex curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
RUN curl -fsSLo postgresql-server-dev.deb 'https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/postgresql-16/postgresql-server-dev-16_16.4-1.pgdg120+2_amd64.deb' \
    && echo '2752c02a5b0d56f81595a81039565c53d17e30654ab1a9b1025a98307ccb7ef8  postgresql-server-dev.deb' | sha256sum -c - \
    && dpkg-deb -x postgresql-server-dev.deb / \
    && curl -fsSLo age.tar.gz https://archive.apache.org/dist/age/PG16/1.6.0/apache-age-1.6.0-src.tar.gz \
    && echo '1e0a434d53d669e5d067721e1eba8c3c3c2ae072709d5f90783beeba6f5e88f592fa5d8808d621b720c22edfe8c698baa9b0adb9c7b4e3e2a83e7a753bd795c8  age.tar.gz' | sha512sum -c - \
    && curl -fsSLo vector.tar.gz https://codeload.github.com/pgvector/pgvector/tar.gz/refs/tags/v0.8.2 \
    && echo '69f4019389af05dc1c9548deb8628e62878e6e207c03907f2b8af2016472cdaa  vector.tar.gz' | sha256sum -c - \
    && mkdir age vector \
    && tar -xzf age.tar.gz --strip-components=1 -C age \
    && tar -xzf vector.tar.gz --strip-components=1 -C vector \
    && make -j2 -C age with_llvm=no PG_CONFIG=/usr/bin/pg_config \
    && make -C age with_llvm=no PG_CONFIG=/usr/bin/pg_config DESTDIR=/extensions install \
    && make -j2 -C vector with_llvm=no PG_CONFIG=/usr/bin/pg_config OPTFLAGS= \
    && make -C vector with_llvm=no PG_CONFIG=/usr/bin/pg_config DESTDIR=/extensions OPTFLAGS= install

FROM postgres:16.4@sha256:e62fbf9d3e2b49816a32c400ed2dba83e3b361e6833e624024309c35d334b412
COPY --from=extensions /extensions/usr/ /usr/
COPY 10-domain-graph.sql /docker-entrypoint-initdb.d/10-domain-graph.sql
COPY 20-age-provisioner.sql /docker-entrypoint-initdb.d/20-age-provisioner.sql
COPY 30-artifact-index.sql /docker-entrypoint-initdb.d/30-artifact-index.sql
USER postgres
