// Provides clinical reference data.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.MappedSuperclass;
import jakarta.persistence.Table;

import java.util.UUID;

@MappedSuperclass
abstract class ReferenceData {
    @Id
    private UUID uuid;

    @Column(nullable = false)
    private String name;

    public UUID getUuid() { return uuid; }
    public String getName() { return name; }
}

@Entity
@Table(name = "location")
class LocationReference extends ReferenceData {
    protected LocationReference() {}
}

@Entity
@Table(name = "patient_identifier_type")
class IdentifierTypeReference extends ReferenceData {
    @Column(name = "system_uri", nullable = false, length = 512)
    private String systemUri;

    @Column(name = "location_required", nullable = false)
    private boolean locationRequired;

    protected IdentifierTypeReference() {}

    public String getSystemUri() { return systemUri; }
    public boolean isLocationRequired() { return locationRequired; }
}

@Entity
@Table(name = "encounter_type")
class EncounterTypeReference extends ReferenceData {
    protected EncounterTypeReference() {}
}

@Entity
@Table(name = "vital_concept")
class VitalConceptReference extends ReferenceData {
    @Column(nullable = false, length = 64)
    private String unit;

    protected VitalConceptReference() {}

    public String getUnit() { return unit; }
}
