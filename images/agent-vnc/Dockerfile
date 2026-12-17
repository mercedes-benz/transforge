# Builds the agent vnc container image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM debian:sid-slim@sha256:221cb1673dc474811ff69c5d40750ad1c7043b45df553072709a58328b6a156e
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends \
    xvfb=2:21.1.26-1 x11vnc=0.9.17-3 websockify=0.13.0+dfsg1-2+b1 libxml2-16=2.15.4+dfsg-1+b1 \
    && rm -rf /var/lib/apt/lists/*
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
ENTRYPOINT ["Xvfb"]
