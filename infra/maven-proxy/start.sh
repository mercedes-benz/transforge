#!/bin/sh
# Implements start.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
set -eu

if ! printf '%s' "$TF4_MAVEN_MIRROR_URL" | LC_ALL=C awk '
  NR == 1 && /^https:\/\/[a-zA-Z0-9.-]+(:[0-9]+)?(\/[a-zA-Z0-9._~%\/-]*)?$/ { valid = 1 }
  END { exit !(NR == 1 && valid) }
'; then
  printf '%s\n' 'TF4_MAVEN_MIRROR_URL must be a credential-free HTTPS repository URL.' >&2
  exit 1
fi
export TF4_MAVEN_MIRROR_URL="${TF4_MAVEN_MIRROR_URL%/}"
envsubst '${TF4_MAVEN_MIRROR_URL}' < /etc/nginx/maven.conf.template > /tmp/nginx.conf
exec nginx -c /tmp/nginx.conf -g 'daemon off;'
