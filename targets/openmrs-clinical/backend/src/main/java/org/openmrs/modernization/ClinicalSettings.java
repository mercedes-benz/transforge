// Defines clinical backend settings.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.NotBlank;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

import java.net.URI;
import java.util.Objects;

@Validated
@ConfigurationProperties("clinical")
record ClinicalSettings(@NotBlank String publicOrigin, @NotBlank String apiAudience, @NotBlank String clientId,
                        @NotBlank String viewerRole, @NotBlank String clinicianRole) {

    @AssertTrue(message = "Viewer and clinician roles must differ")
    public boolean isRoleMappingDistinct() {
        return !Objects.equals(viewerRole, clinicianRole);
    }

    @AssertTrue(message = "Public origin must be an HTTP(S) origin without a path, query or fragment")
    public boolean isPublicOriginValid() {
        try {
            URI origin = URI.create(publicOrigin == null ? "" : publicOrigin);
            return ("https".equals(origin.getScheme()) || "http".equals(origin.getScheme()))
                    && origin.getHost() != null && origin.getRawUserInfo() == null
                    && origin.getRawPath().isEmpty() && origin.getRawQuery() == null
                    && origin.getRawFragment() == null;
        } catch (IllegalArgumentException exception) {
            return false;
        }
    }
}
