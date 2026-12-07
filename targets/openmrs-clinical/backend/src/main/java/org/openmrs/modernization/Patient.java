// Implements patient.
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

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@Entity
@Table(name = "patient")
public class Patient {
    @Id
    UUID uuid;

    @Column(nullable = false, length = 1)
    String gender;

    @Column(nullable = false)
    LocalDate birthdate;

    @ElementCollection
    @CollectionTable(name = "patient_name", joinColumns = @JoinColumn(name = "patient_uuid"))
    @OrderBy("preferred DESC, uuid ASC")
    List<Name> names = new ArrayList<>();

    @ElementCollection
    @CollectionTable(name = "patient_identifier", joinColumns = @JoinColumn(name = "patient_uuid"))
    @OrderBy("preferred DESC, uuid ASC")
    List<Identifier> identifiers = new ArrayList<>();

    protected Patient() {}

    Patient(String gender, LocalDate birthdate, List<Name> names, List<Identifier> identifiers) {
        this.uuid = UUID.randomUUID();
        this.gender = gender;
        this.birthdate = birthdate;
        this.names.addAll(names);
        this.identifiers.addAll(identifiers);
        this.names.sort(java.util.Comparator.comparing((Name name) -> name.preferred).reversed()
                .thenComparing(name -> name.uuid));
        this.identifiers.sort(java.util.Comparator.comparing((Identifier id) -> id.preferred).reversed()
                .thenComparing(id -> id.uuid));
    }
}

@Embeddable
class Name {
    @Column(nullable = false)
    UUID uuid;

    @Column(name = "given_name", nullable = false, length = 100)
    String givenName;

    @Column(name = "family_name", nullable = false, length = 100)
    String familyName;

    @Column(nullable = false)
    boolean preferred;

    protected Name() {}

    Name(String givenName, String familyName, boolean preferred) {
        this.uuid = UUID.randomUUID();
        this.givenName = givenName;
        this.familyName = familyName;
        this.preferred = preferred;
    }
}

@Embeddable
class Identifier {
    @Column(nullable = false)
    UUID uuid;

    @Column(nullable = false, length = 100)
    String identifier;

    @ManyToOne(optional = false)
    @JoinColumn(name = "identifier_type_uuid", nullable = false)
    IdentifierTypeReference type;

    @ManyToOne
    @JoinColumn(name = "location_uuid")
    LocationReference location;

    @Column(nullable = false)
    boolean preferred;

    protected Identifier() {}

    Identifier(String identifier, IdentifierTypeReference type, LocationReference location, boolean preferred) {
        this.uuid = UUID.randomUUID();
        this.identifier = identifier;
        this.type = type;
        this.location = location;
        this.preferred = preferred;
    }
}
