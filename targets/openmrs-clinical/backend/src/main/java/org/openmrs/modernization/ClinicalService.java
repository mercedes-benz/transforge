// Coordinates clinical operations.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import jakarta.persistence.EntityManager;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;

import static org.openmrs.modernization.ClinicalInputs.*;

@Service
@Transactional(readOnly = true)
class ClinicalService {
    private final PatientRepository patients;
    private final EncounterRepository encounters;
    private final EntityManager entities;

    ClinicalService(PatientRepository patients, EncounterRepository encounters, EntityManager entities) {
        this.patients = patients;
        this.encounters = encounters;
        this.entities = entities;
    }

    public Map<String, Object> openMrsPatient(UUID uuid) {
        return OpenMrsViews.patient(findPatient(uuid), true);
    }

    public List<Map<String, Object>> openMrsSearch(String query, int offset, int limit, boolean full) {
        String term = query.strip();
        var page = new OffsetPage(offset, limit);
        return patients.searchOpenMrs(term, "%" + escapeLike(term) + "%", page)
                .stream().map(patient -> OpenMrsViews.patient(patient, full)).toList();
    }

    public Map<String, Object> fhirPatient(UUID uuid) {
        return FhirViews.patient(findPatient(uuid));
    }

    public Page<Map<String, Object>> fhirSearch(FhirSearch filter) {
        return patients.searchFhir(filter.filterId(), filter.id(), !filter.name().isEmpty(),
                escapeLike(filter.name()) + "%", filter.filterIdentifier(), filter.filterSystem(), filter.system(),
                !filter.value().isEmpty(), filter.value(), PageRequest.of(filter.page(), Math.max(filter.count(), 1)))
                .map(FhirViews::patient);
    }

    @Transactional
    public Map<String, Object> register(RegisterPatient input) {
        PersonInput person = input.person();
        LocalDate birthdate = birthdate(person.birthdate());
        String gender = switch (person.gender().strip().toLowerCase(Locale.ROOT)) {
            case "m", "male" -> "M";
            case "f", "female" -> "F";
            case "o", "other" -> "O";
            case "u", "unknown" -> "U";
            default -> throw ApiProblem.invalid("Unsupported gender");
        };

        int preferredName = preferredIndex(person.names(), NameInput::preferred, "name");
        List<Name> names = new ArrayList<>();
        for (int index = 0; index < person.names().size(); index++) {
            NameInput name = person.names().get(index);
            names.add(new Name(name.givenName().strip(), name.familyName().strip(), index == preferredName));
        }

        int preferredIdentifier = preferredIndex(input.identifiers(), IdentifierInput::preferred, "identifier");
        List<Identifier> identifiers = new ArrayList<>();
        for (int index = 0; index < input.identifiers().size(); index++) {
            IdentifierInput identifier = input.identifiers().get(index);
            var type = reference(IdentifierTypeReference.class, identifier.identifierType(), "identifierType");
            if (identifier.location() == null && type.isLocationRequired()) {
                throw ApiProblem.invalid("Identifier location is required for this identifier type");
            }
            var location = identifier.location() == null ? null
                    : reference(LocationReference.class, identifier.location(), "identifier location");
            identifiers.add(new Identifier(identifier.identifier().strip(), type, location, index == preferredIdentifier));
        }

        return OpenMrsViews.patient(patients.saveAndFlush(new Patient(gender, birthdate, names, identifiers)), true);
    }

    public Map<String, Object> encounter(UUID uuid) {
        return OpenMrsViews.encounter(encounters.findById(uuid)
                .orElseThrow(() -> ApiProblem.missing("Encounter not found")));
    }

    @Transactional
    public Map<String, Object> record(RecordEncounter input) {
        if (!patients.existsById(input.patient())) {
            throw ApiProblem.invalid("Unknown patient reference");
        }
        var location = reference(LocationReference.class, input.location(), "location");
        var type = reference(EncounterTypeReference.class, input.encounterType(), "encounterType");
        Instant time = input.encounterDatetime() == null ? Instant.now() : encounterTime(input.encounterDatetime());
        List<Observation> observations = input.obs().stream().map(obs -> {
            if (obs.person() != null && !obs.person().equals(input.patient())) {
                throw ApiProblem.invalid("Observation person must match the encounter patient");
            }
            var concept = reference(VitalConceptReference.class, obs.concept(), "vital concept");
            return new Observation(concept, obs.value());
        }).toList();
        return OpenMrsViews.encounter(encounters.saveAndFlush(new Encounter(input.patient(), type, location, time, observations)));
    }

    public List<Map<String, Object>> referenceList(String resource, int offset, int limit) {
        Class<? extends ReferenceData> type = switch (resource) {
            case "location" -> LocationReference.class;
            case "patientidentifiertype" -> IdentifierTypeReference.class;
            case "encountertype" -> EncounterTypeReference.class;
            case "concept" -> VitalConceptReference.class;
            default -> throw ApiProblem.missing("Reference resource not found");
        };
        return entities.createQuery("select item from " + type.getSimpleName() + " item order by item.name, item.uuid", type)
                .setFirstResult(offset).setMaxResults(limit).getResultList().stream().map(OpenMrsViews::reference).toList();
    }

    private Patient findPatient(UUID uuid) {
        return patients.findById(uuid).orElseThrow(() -> ApiProblem.missing("Patient not found"));
    }

    private <T extends ReferenceData> T reference(Class<T> type, UUID uuid, String field) {
        T reference = entities.find(type, uuid);
        if (reference == null) {
            throw ApiProblem.invalid("Unknown " + field + " reference");
        }
        return reference;
    }

    private static <T> int preferredIndex(List<T> items, Predicate<T> isPreferred, String label) {
        int preferred = -1;
        for (int index = 0; index < items.size(); index++) {
            if (isPreferred.test(items.get(index))) {
                if (preferred != -1) {
                    throw ApiProblem.invalid("At most one " + label + " may be preferred");
                }
                preferred = index;
            }
        }
        return Math.max(preferred, 0);
    }

    private static LocalDate birthdate(String text) {
        try {
            LocalDate date = text.contains("T") ? parseOffset(text).toLocalDate() : LocalDate.parse(text);
            if (date.getYear() < 1 || date.isAfter(LocalDate.now(ZoneOffset.UTC))) {
                throw ApiProblem.invalid("Birthdate is outside the allowed range");
            }
            return date;
        } catch (DateTimeParseException exception) {
            throw ApiProblem.invalid("Birthdate must be an ISO date or offset date-time");
        }
    }

    private static Instant encounterTime(String text) {
        try {
            OffsetDateTime time = parseOffset(text);
            if (time.getYear() < 1 || time.getYear() > 9999) {
                throw ApiProblem.invalid("Encounter datetime is outside the allowed range");
            }
            return time.toInstant().truncatedTo(java.time.temporal.ChronoUnit.MICROS);
        } catch (DateTimeParseException exception) {
            throw ApiProblem.invalid("Encounter datetime must be an ISO offset date-time");
        }
    }

    private static OffsetDateTime parseOffset(String text) {
        return OffsetDateTime.parse(text.replaceFirst("([+-]\\d{2})(\\d{2})$", "$1:$2"));
    }

    private static String escapeLike(String text) {
        return text.toLowerCase(Locale.ROOT).replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }
}
