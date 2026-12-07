# Builds the agent vnc container image.
# SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM node:22.18.0-slim@sha256:752ea8a2f758c34002a0461bd9f1cee4f9a3c36d48494586f60ffce1fc708e0e
RUN apt-get update && apt-get install -y --no-install-recommends \
    xvfb=2:21.1.7-3+deb12u13 x11vnc=0.9.16-9 websockify=0.10.0+dfsg1-4+b1 \
    && rm -rf /var/lib/apt/lists/*
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
ENTRYPOINT ["Xvfb"]
