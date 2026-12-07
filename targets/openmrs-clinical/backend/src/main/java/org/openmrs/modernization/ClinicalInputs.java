// Defines request inputs for clinical operations.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;

import java.math.BigDecimal;
import java.util.List;
import java.util.UUID;

final class ClinicalInputs {
    private ClinicalInputs() {}

    record RegisterPatient(@NotNull @Valid PersonInput person,
                           @NotNull @Size(min = 1, max = 10) List<@NotNull @Valid IdentifierInput> identifiers) {}

    record PersonInput(@NotBlank @Size(max = 16) String gender, @NotBlank @Size(max = 40) String birthdate,
                       @NotNull @Size(min = 1, max = 10) List<@NotNull @Valid NameInput> names) {}

    record NameInput(@NotBlank @Size(max = 100) String givenName, @NotBlank @Size(max = 100) String familyName,
                     boolean preferred) {}

    record IdentifierInput(@NotBlank @Size(max = 100) String identifier, @NotNull UUID identifierType,
                           UUID location, boolean preferred) {}

    record RecordEncounter(@NotNull UUID patient, @NotNull UUID encounterType, @NotNull UUID location,
                           @Size(max = 40) String encounterDatetime,
                           @NotNull @Size(min = 1, max = 50) List<@NotNull @Valid ObservationInput> obs) {}

    record ObservationInput(@NotNull UUID concept, @NotNull @Positive @Digits(integer = 10, fraction = 6) BigDecimal value,
                            UUID person) {}
}
