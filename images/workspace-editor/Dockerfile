# Builds the isolated workspace terminal and editor image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM alpine:3.25.0@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc
RUN apk add --no-cache ttyd=1.7.7-r0
COPY images/workspace-editor/ttyd-LICENSE.txt /usr/share/licenses/ttyd/LICENSE
ENV HOME=/tmp
WORKDIR /workspace
USER 1000:1000
EXPOSE 7681
ENTRYPOINT ["/usr/bin/ttyd"]
CMD ["-W", "-O", "-m", "1", "-p", "7681", "/bin/sh"]
