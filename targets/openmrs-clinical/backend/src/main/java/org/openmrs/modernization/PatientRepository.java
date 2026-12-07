// Reads and writes patient records.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.UUID;

interface PatientRepository extends JpaRepository<Patient, UUID> {
    @Query("""
            select patient from Patient patient where :term = '' or exists (
                select named.uuid from Patient named join named.names name
                where named.uuid = patient.uuid and (
                    lower(name.givenName) like :pattern escape '!' or
                    lower(name.familyName) like :pattern escape '!' or
                    lower(concat(name.givenName, ' ', name.familyName)) like :pattern escape '!'
                )
            ) or exists (
                select identified.uuid from Patient identified join identified.identifiers identifier
                where identified.uuid = patient.uuid and lower(identifier.identifier) like :pattern escape '!'
            ) order by patient.uuid
            """)
    List<Patient> searchOpenMrs(@Param("term") String term, @Param("pattern") String pattern, Pageable page);

    @Query("""
            select patient from Patient patient where (:filterId = false or patient.uuid = :id)
            and (:filterName = false or exists (
                select named.uuid from Patient named join named.names name
                where named.uuid = patient.uuid and (
                    lower(name.givenName) like :namePattern escape '!' or
                    lower(name.familyName) like :namePattern escape '!' or
                    lower(concat(name.givenName, ' ', name.familyName)) like :namePattern escape '!'
                )
            )) and (:filterIdentifier = false or exists (
                select identified.uuid from Patient identified join identified.identifiers identifier
                join identifier.type type
                where identified.uuid = patient.uuid
                    and (:filterSystem = false or type.systemUri = :system)
                    and (:filterValue = false or identifier.identifier = :value)
            )) order by patient.uuid
            """)
    Page<Patient> searchFhir(@Param("filterId") boolean filterId, @Param("id") UUID id,
                             @Param("filterName") boolean filterName, @Param("namePattern") String namePattern,
                             @Param("filterIdentifier") boolean filterIdentifier, @Param("filterSystem") boolean filterSystem,
                             @Param("system") String system, @Param("filterValue") boolean filterValue,
                             @Param("value") String value, Pageable page);
}
