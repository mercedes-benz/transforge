// Reads and writes encounter records.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.UUID;

interface EncounterRepository extends JpaRepository<Encounter, UUID> {}
