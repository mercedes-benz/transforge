// Implements encounter.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import jakarta.persistence.CollectionTable;
import jakarta.persistence.Column;
import jakarta.persistence.ElementCollection;
import jakarta.persistence.Embeddable;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.OrderBy;
import jakarta.persistence.Table;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@Entity
@Table(name = "encounter")
public class Encounter {
    @Id
    UUID uuid;

    @Column(name = "patient_uuid", nullable = false)
    UUID patientUuid;

    @ManyToOne(optional = false)
    @JoinColumn(name = "encounter_type_uuid", nullable = false)
    EncounterTypeReference encounterType;

    @ManyToOne(optional = false)
    @JoinColumn(name = "location_uuid", nullable = false)
    LocationReference location;

    @Column(name = "encounter_datetime", nullable = false)
    Instant encounterDatetime;

    @ElementCollection
    @CollectionTable(name = "obs", joinColumns = @JoinColumn(name = "encounter_uuid"))
    @OrderBy("uuid ASC")
    List<Observation> observations = new ArrayList<>();

    protected Encounter() {}

    Encounter(UUID patientUuid, EncounterTypeReference encounterType, LocationReference location,
              Instant encounterDatetime, List<Observation> observations) {
        this.uuid = UUID.randomUUID();
        this.patientUuid = patientUuid;
        this.encounterType = encounterType;
        this.location = location;
        this.encounterDatetime = encounterDatetime;
        this.observations.addAll(observations);
        this.observations.sort(java.util.Comparator.comparing(observation -> observation.uuid));
    }
}

@Embeddable
class Observation {
    @Column(nullable = false)
    UUID uuid;

    @ManyToOne(optional = false)
    @JoinColumn(name = "concept_uuid", nullable = false)
    VitalConceptReference concept;

    @Column(name = "value_numeric", nullable = false, precision = 16, scale = 6)
    BigDecimal value;

    protected Observation() {}

    Observation(VitalConceptReference concept, BigDecimal value) {
        this.uuid = UUID.randomUUID();
        this.concept = concept;
        this.value = value;
    }
}
