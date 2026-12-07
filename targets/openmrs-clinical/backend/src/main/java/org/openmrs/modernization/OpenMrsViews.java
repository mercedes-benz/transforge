// Builds OpenMRS-compatible response views.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

final class OpenMrsViews {
    private OpenMrsViews() {}

    static Map<String, Object> patient(Patient patient, boolean full) {
        Name preferred = patient.names.getFirst();
        String display = displayName(preferred);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("uuid", patient.uuid);
        result.put("display", display);
        result.put("links", self("patient", patient.uuid));
        if (full) {
            result.put("identifiers", patient.identifiers.stream().map(OpenMrsViews::identifier).toList());
            result.put("person", Map.of("uuid", patient.uuid, "display", display, "gender", patient.gender,
                    "birthdate", patient.birthdate, "preferredName", name(preferred),
                    "names", patient.names.stream().map(OpenMrsViews::name).toList()));
        }
        return result;
    }

    static Map<String, Object> encounter(Encounter encounter) {
        return Map.of("uuid", encounter.uuid, "encounterDatetime", encounter.encounterDatetime,
                "patient", Map.of("uuid", encounter.patientUuid, "links", self("patient", encounter.patientUuid)),
                "encounterType", reference(encounter.encounterType), "location", reference(encounter.location),
                "obs", encounter.observations.stream().map(observation -> Map.of(
                        "uuid", observation.uuid, "concept", reference(observation.concept), "value", observation.value,
                        "obsDatetime", encounter.encounterDatetime)).toList(),
                "links", self("encounter", encounter.uuid));
    }

    static Map<String, Object> reference(ReferenceData reference) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("uuid", reference.getUuid());
        result.put("display", reference.getName());
        result.put("name", reference.getName());
        if (reference instanceof IdentifierTypeReference identifierType) {
            result.put("systemUri", identifierType.getSystemUri());
            result.put("locationRequired", identifierType.isLocationRequired());
        }
        if (reference instanceof VitalConceptReference vitalConcept) {
            result.put("unit", vitalConcept.getUnit());
        }
        return result;
    }

    private static Map<String, Object> name(Name name) {
        return Map.of("uuid", name.uuid, "display", displayName(name), "givenName", name.givenName,
                "familyName", name.familyName, "preferred", name.preferred);
    }

    private static Map<String, Object> identifier(Identifier identifier) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("uuid", identifier.uuid);
        result.put("identifier", identifier.identifier);
        result.put("display", identifier.type.getName() + " = " + identifier.identifier);
        result.put("identifierType", reference(identifier.type));
        result.put("preferred", identifier.preferred);
        result.put("location", identifier.location == null ? null : reference(identifier.location));
        return result;
    }

    private static String displayName(Name name) {
        return name.givenName + " " + name.familyName;
    }

    private static List<Map<String, String>> self(String resource, UUID uuid) {
        return List.of(Map.of("rel", "self", "uri", "/ws/rest/v1/" + resource + "/" + uuid));
    }
}
