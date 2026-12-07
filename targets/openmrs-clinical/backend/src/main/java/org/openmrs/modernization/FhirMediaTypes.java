// Defines media types for FHIR responses.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import org.springframework.http.MediaType;
import org.springframework.web.HttpMediaTypeNotAcceptableException;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.accept.HeaderContentNegotiationStrategy;

import java.util.List;

final class FhirMediaTypes {
    static final String FHIR_JSON = "application/fhir+json";
    private static final List<MediaType> RESPONSE_TYPES = List.of(MediaType.valueOf(FHIR_JSON), MediaType.APPLICATION_JSON);

    private FhirMediaTypes() {}

    static MediaType selectErrorFormat(NativeWebRequest request) {
        try {
            for (MediaType requested : new HeaderContentNegotiationStrategy().resolveMediaTypes(request)) {
                if (requested.getQualityValue() > 0) {
                    for (MediaType supported : RESPONSE_TYPES) {
                        if (requested.isCompatibleWith(supported)) {
                            return supported;
                        }
                    }
                }
            }
        } catch (HttpMediaTypeNotAcceptableException exception) {
            return null;
        }
        return null;
    }
}
