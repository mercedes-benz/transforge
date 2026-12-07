// Handles FHIR search inputs.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import org.springframework.util.MultiValueMap;

import java.util.Set;
import java.util.UUID;

record FhirSearch(boolean filterId, UUID id, String name, boolean filterIdentifier, boolean filterSystem,
                  String system, String value, int count, int page) {
    private static final Set<String> SUPPORTED = Set.of("_id", "name", "identifier", "_count", "_page");

    static FhirSearch from(MultiValueMap<String, String> parameters) {
        parameters.forEach((field, values) -> {
            if (!SUPPORTED.contains(field) || values.size() != 1) {
                throw ApiProblem.invalid("Unsupported or repeated Patient search parameter");
            }
            String value = values.getFirst();
            if (value.isBlank() || value.length() > 620 || value.indexOf('\0') >= 0) {
                throw ApiProblem.invalid("Invalid Patient search parameter value");
            }
        });

        String id = parameters.getFirst("_id");
        if (id != null && !id.matches("[A-Za-z0-9.\\-]{1,64}")) {
            throw ApiProblem.invalid("Invalid FHIR logical id");
        }

        String name = parameters.getFirst("name");
        String identifier = parameters.getFirst("identifier");
        if ((name != null && (name.length() > 200 || hasListSyntax(name)))
                || (identifier != null && hasListSyntax(identifier))) {
            throw ApiProblem.invalid("Search lists and escaped search values are not supported");
        }

        boolean filterSystem = identifier != null && identifier.contains("|");
        String system = "";
        String value = identifier == null ? "" : identifier;
        if (filterSystem) {
            String[] token = identifier.split("\\|", -1);
            if (token.length != 2 || (token[0].isEmpty() && token[1].isEmpty())) {
                throw ApiProblem.invalid("Invalid identifier token");
            }
            system = token[0];
            value = token[1];
        }

        int count = number(parameters.getFirst("_count"), 50, 100);
        int page = number(parameters.getFirst("_page"), 0, 1_000_000);
        if (count == 0 && page != 0) {
            throw ApiProblem.invalid("Count-only searches do not support paging");
        }
        return new FhirSearch(id != null, patientUuid(id), name == null ? "" : name.strip(), identifier != null,
                filterSystem, system, value, count, page);
    }

    static UUID patientUuid(String id) {
        if (id == null || id.length() != 36) {
            return null;
        }
        try {
            UUID uuid = UUID.fromString(id);
            return uuid.toString().equals(id) ? uuid : null;
        } catch (IllegalArgumentException exception) {
            return null;
        }
    }

    private static boolean hasListSyntax(String value) {
        return value.contains(",") || value.contains("\\");
    }

    private static int number(String value, int fallback, int max) {
        if (value == null) {
            return fallback;
        }
        if (value.matches("[0-9]{1,7}")) {
            int parsed = Integer.parseInt(value);
            if (parsed <= max) {
                return parsed;
            }
        }
        throw ApiProblem.invalid("Invalid FHIR paging parameter");
    }
}
