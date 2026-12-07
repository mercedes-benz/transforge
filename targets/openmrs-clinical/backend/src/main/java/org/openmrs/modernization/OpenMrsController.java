// Handles OpenMRS-compatible API requests.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Size;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping(value = OpenMrsController.BASE, produces = MediaType.APPLICATION_JSON_VALUE)
class OpenMrsController {
    static final String BASE = "/ws/rest/v1";
    private final ClinicalService service;

    OpenMrsController(ClinicalService service) {
        this.service = service;
    }

    @GetMapping("/patient")
    Map<String, List<Map<String, Object>>> search(@RequestParam(defaultValue = "") @Size(max = 200) String q,
            @RequestParam(defaultValue = "0") @Min(0) @Max(1_000_000) int startIndex,
            @RequestParam(defaultValue = "50") @Min(1) @Max(100) int limit,
            @RequestParam(defaultValue = "default") String v) {
        boolean full = switch (v) {
            case "ref" -> false;
            case "default", "full" -> true;
            default -> throw ApiProblem.invalid("Unsupported patient representation");
        };
        return Map.of("results", service.openMrsSearch(q, startIndex, limit, full));
    }

    @GetMapping("/patient/{uuid}")
    Map<String, Object> readPatient(@PathVariable UUID uuid) {
        return service.openMrsPatient(uuid);
    }

    @PostMapping(value = "/patient", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<Map<String, Object>> register(@Valid @RequestBody ClinicalInputs.RegisterPatient input) {
        return created("patient", service.register(input));
    }

    @GetMapping("/encounter/{uuid}")
    Map<String, Object> readEncounter(@PathVariable UUID uuid) {
        return service.encounter(uuid);
    }

    @PostMapping(value = "/encounter", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<Map<String, Object>> record(@Valid @RequestBody ClinicalInputs.RecordEncounter input) {
        return created("encounter", service.record(input));
    }

    @GetMapping("/{resource:location|patientidentifiertype|encountertype|concept}")
    Map<String, List<Map<String, Object>>> referenceList(@PathVariable String resource,
            @RequestParam(defaultValue = "0") @Min(0) @Max(1_000_000) int startIndex,
            @RequestParam(defaultValue = "50") @Min(1) @Max(100) int limit) {
        return Map.of("results", service.referenceList(resource, startIndex, limit));
    }

    private static ResponseEntity<Map<String, Object>> created(String resource, Map<String, Object> body) {
        return ResponseEntity.created(URI.create(BASE + "/" + resource + "/" + body.get("uuid"))).body(body);
    }
}
