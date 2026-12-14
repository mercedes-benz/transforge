# Builds the pinned spring-petclinic revision unmodified as the legacy parity reference.
# Build context: a `git archive` of the pinned spring-petclinic commit; this Dockerfile is the only added file.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM maven:3.9.16-eclipse-temurin-21@sha256:99e61abcff91a9b1333463bd8451fb18495d6eba9250ac66a338b518f8278320 AS build
WORKDIR /src
COPY . .
RUN mvn -B -q -DskipTests -Dcheckstyle.skip=true -Dspring-javaformat.skip=true -Dcyclonedx.skip=true package \
    && cp target/spring-petclinic-*.jar /src/app.jar

FROM maven:3.9.16-eclipse-temurin-21@sha256:99e61abcff91a9b1333463bd8451fb18495d6eba9250ac66a338b518f8278320
RUN apt-get update && apt-get -y --no-install-recommends upgrade && rm -rf /var/lib/apt/lists/* /usr/share/maven /root/.m2
WORKDIR /app
COPY --from=build --chown=10001:10001 /src/app.jar /app/app.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-Djava.io.tmpdir=/tmp", "-jar", "/app/app.jar"]
