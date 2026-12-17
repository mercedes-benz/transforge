# Builds the fixtures container image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM node:22.18.0-slim@sha256:752ea8a2f758c34002a0461bd9f1cee4f9a3c36d48494586f60ffce1fc708e0e
WORKDIR /app
COPY twins/s3-mock/server.mjs s3-mock/server.mjs
COPY twins/svf-pdf/server.mjs svf-pdf/server.mjs
USER 1000:1000
ENTRYPOINT ["node"]
