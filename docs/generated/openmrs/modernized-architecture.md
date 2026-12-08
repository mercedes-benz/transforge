<!-- Documents modernized architecture. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# OpenMRS 2.4 / Reference Application 2.12 to Spring Boot and React — modernized architecture

Run: openmrs-1796420867638

- Java 21/Spring Boot 3 exposes protected OpenMRS-shaped REST endpoints and FHIR R4 Patient operations. React uses OIDC PKCE.

### Graph evidence
- target-api: GET /ws/fhir2/R4/metadata
- target-api: GET /ws/rest/v1/patient?q=TF4ParityNoMatch
- target-api: GET /ws/fhir2/R4/Patient
- target-api: POST /ws/rest/v1/patient
