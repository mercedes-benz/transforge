-- Implements v1  clinical schema.
-- SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
CREATE TABLE location (
    uuid uuid PRIMARY KEY,
    name varchar(255) NOT NULL
);

CREATE TABLE patient_identifier_type (
    uuid uuid PRIMARY KEY,
    name varchar(255) NOT NULL,
    system_uri varchar(512) NOT NULL,
    location_required boolean NOT NULL
);

CREATE TABLE encounter_type (
    uuid uuid PRIMARY KEY,
    name varchar(255) NOT NULL
);

CREATE TABLE vital_concept (
    uuid uuid PRIMARY KEY,
    name varchar(255) NOT NULL,
    unit varchar(64) NOT NULL
);

CREATE TABLE patient (
    uuid uuid PRIMARY KEY,
    gender varchar(1) NOT NULL CHECK (gender IN ('M', 'F', 'O', 'U')),
    birthdate date NOT NULL
);

CREATE TABLE patient_name (
    uuid uuid PRIMARY KEY,
    patient_uuid uuid NOT NULL REFERENCES patient(uuid),
    given_name varchar(100) NOT NULL,
    family_name varchar(100) NOT NULL,
    preferred boolean NOT NULL
);
CREATE INDEX patient_name_owner_idx ON patient_name (patient_uuid);
CREATE UNIQUE INDEX patient_name_preferred_idx ON patient_name (patient_uuid) WHERE preferred;

CREATE TABLE patient_identifier (
    uuid uuid PRIMARY KEY,
    patient_uuid uuid NOT NULL REFERENCES patient(uuid),
    identifier varchar(100) NOT NULL,
    identifier_type_uuid uuid NOT NULL REFERENCES patient_identifier_type(uuid),
    location_uuid uuid REFERENCES location(uuid),
    preferred boolean NOT NULL,
    UNIQUE (identifier_type_uuid, identifier)
);
CREATE INDEX patient_identifier_owner_idx ON patient_identifier (patient_uuid);
CREATE INDEX patient_identifier_value_idx ON patient_identifier (identifier);
CREATE UNIQUE INDEX patient_identifier_preferred_idx ON patient_identifier (patient_uuid) WHERE preferred;

CREATE TABLE encounter (
    uuid uuid PRIMARY KEY,
    patient_uuid uuid NOT NULL REFERENCES patient(uuid),
    encounter_type_uuid uuid NOT NULL REFERENCES encounter_type(uuid),
    location_uuid uuid NOT NULL REFERENCES location(uuid),
    encounter_datetime timestamptz NOT NULL
);
CREATE INDEX encounter_patient_idx ON encounter (patient_uuid);

CREATE TABLE obs (
    uuid uuid PRIMARY KEY,
    encounter_uuid uuid NOT NULL REFERENCES encounter(uuid),
    concept_uuid uuid NOT NULL REFERENCES vital_concept(uuid),
    value_numeric numeric(16, 6) NOT NULL CHECK (value_numeric > 0)
);
CREATE INDEX obs_encounter_idx ON obs (encounter_uuid);
