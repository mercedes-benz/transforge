// Handles FHIR API requests.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import org.springframework.http.MediaType;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping(value = FhirController.BASE, produces = {FhirMediaTypes.FHIR_JSON, MediaType.APPLICATION_JSON_VALUE})
class FhirController {
    static final String BASE = "/ws/fhir2/R4";
    private final String baseUrl;
    private final ClinicalService service;

    FhirController(ClinicalSettings settings, ClinicalService service) {
        this.baseUrl = settings.publicOrigin() + BASE;
        this.service = service;
    }

    @GetMapping("/metadata")
    ResponseEntity<Map<String, Object>> capability() {
        return fhirResponse(FhirViews.capability(baseUrl));
    }

    @GetMapping("/Patient")
    ResponseEntity<Map<String, Object>> search(@RequestParam MultiValueMap<String, String> parameters) {
        FhirSearch filter = FhirSearch.from(parameters);
        return fhirResponse(FhirViews.bundle(baseUrl, parameters, filter, service.fhirSearch(filter)));
    }

    @GetMapping("/Patient/{id}")
    ResponseEntity<Map<String, Object>> read(@PathVariable String id) {
        UUID uuid = FhirSearch.patientUuid(id);
        if (uuid == null) {
            throw ApiProblem.missing("Patient not found");
        }
        return fhirResponse(service.fhirPatient(uuid));
    }

    private static ResponseEntity<Map<String, Object>> fhirResponse(Map<String, Object> resource) {
        return ResponseEntity.ok().varyBy(HttpHeaders.ACCEPT).body(resource);
    }
}
