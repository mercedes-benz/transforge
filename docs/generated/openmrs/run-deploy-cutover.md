<!-- Documents run deploy cutover. -->
<!-- SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# OpenMRS 2.4 / Reference Application 2.12 to Spring Boot and React — run deploy cutover

Run: openmrs-1796420867638

### Run
- Use pinned legacy artifacts and a synthetic database. Build the target from targets/openmrs-clinical.

### Deploy
- Configure PostgreSQL, an OIDC issuer and an API audience before starting the application.

### Cutover
- Do not cut over until user-role, clinical write, database and browser workflows pass on both stacks.
