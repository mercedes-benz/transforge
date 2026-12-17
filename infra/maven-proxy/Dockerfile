# Builds the maven proxy container image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM nginxinc/nginx-unprivileged@sha256:808f7846d21a9c94cf53833e8807a00a33fd0b65cc47fb05b79efe366c2d201f
COPY nginx.conf /etc/nginx/maven.conf.template
COPY start.sh /usr/local/bin/start-maven-proxy
USER 101:101
ENTRYPOINT ["/bin/sh", "/usr/local/bin/start-maven-proxy"]
