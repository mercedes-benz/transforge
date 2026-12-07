// Builds FHIR response views.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import org.springframework.data.domain.Page;
import org.springframework.util.MultiValueMap;
import org.springframework.web.util.UriComponentsBuilder;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

final class FhirViews {
    private FhirViews() {}

    static Map<String, Object> capability(String baseUrl) {
        var interactions = List.of(Map.of("code", "read"), Map.of("code", "search-type"));
        var parameters = List.of(searchParam("_id", "Resource-id", "token"),
                searchParam("name", "Patient-name", "string"), searchParam("identifier", "Patient-identifier", "token"));
        var patient = Map.of("type", "Patient", "interaction", interactions, "searchParam", parameters);
        return Map.of("resourceType", "CapabilityStatement", "status", "active", "date", "2026-12-04",
                "kind", "instance", "fhirVersion", "4.0.1", "format", List.of(FhirMediaTypes.FHIR_JSON, "application/json"),
                "implementation", Map.of("description", "OpenMRS clinical modernization", "url", baseUrl),
                "rest", List.of(Map.of("mode", "server", "resource", List.of(patient))));
    }

    static Map<String, Object> patient(Patient patient) {
        String gender = switch (patient.gender) {
            case "M" -> "male";
            case "F" -> "female";
            case "O" -> "other";
            default -> "unknown";
        };
        return Map.of("resourceType", "Patient", "id", patient.uuid.toString(), "active", true,
                "gender", gender, "birthDate", patient.birthdate.toString(),
                "name", patient.names.stream().map(name -> Map.of("use", name.preferred ? "usual" : "official",
                        "family", name.familyName, "given", List.of(name.givenName))).toList(),
                "identifier", patient.identifiers.stream().map(id -> Map.of(
                        "system", id.type.getSystemUri(), "value", id.identifier)).toList());
    }

    static Map<String, Object> bundle(String baseUrl, MultiValueMap<String, String> parameters, FhirSearch filter,
                                      Page<Map<String, Object>> results) {
        String searchUrl = baseUrl + "/Patient";
        List<Map<String, String>> links = new ArrayList<>();
        links.add(link("self", searchUrl, parameters, null));
        if (filter.count() > 0 && results.hasNext()) {
            links.add(link("next", searchUrl, parameters, filter.page() + 1));
        }
        if (filter.count() > 0 && results.hasPrevious()) {
            links.add(link("previous", searchUrl, parameters, filter.page() - 1));
        }

        Map<String, Object> bundle = new LinkedHashMap<>();
        bundle.put("resourceType", "Bundle");
        bundle.put("type", "searchset");
        bundle.put("total", results.getTotalElements());
        bundle.put("link", links);
        if (filter.count() > 0 && results.hasContent()) {
            bundle.put("entry", results.getContent().stream().map(patient -> Map.of(
                    "fullUrl", searchUrl + "/" + patient.get("id"), "resource", patient,
                    "search", Map.of("mode", "match"))).toList());
        }
        return bundle;
    }

    private static Map<String, String> searchParam(String name, String definition, String type) {
        return Map.of("name", name, "definition", "http://hl7.org/fhir/SearchParameter/" + definition, "type", type);
    }

    private static Map<String, String> link(String rel, String searchUrl, MultiValueMap<String, String> parameters,
                                            Integer page) {
        var builder = UriComponentsBuilder.fromUriString(searchUrl);
        Map<String, Object> values = new LinkedHashMap<>();
        parameters.forEach((key, input) -> {
            if (page == null || !key.equals("_page")) {
                String variable = "value" + values.size();
                builder.queryParam(key, "{" + variable + "}");
                values.put(variable, input.getFirst());
            }
        });
        if (page != null) {
            builder.queryParam("_page", page);
        }
        return Map.of("relation", rel, "url", builder.encode().buildAndExpand(values).toUriString());
    }
}
