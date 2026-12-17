# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
RUN apt-get update \
    && apt-get install -y --no-install-recommends squid=6.13-2+deb13u4 \
    && rm -rf /var/lib/apt/lists/*
COPY squid.conf /etc/squid/tf4.conf
RUN squid -k parse -f /etc/squid/tf4.conf
USER 1000:1000
EXPOSE 3128
ENTRYPOINT ["/usr/sbin/squid", "-N", "-f", "/etc/squid/tf4.conf"]
