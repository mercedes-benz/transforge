// Configures browser access to the clinical backend.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.config.annotation.ViewControllerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration(proxyBeanMethods = false)
class BrowserConfiguration implements WebMvcConfigurer {
    @Override
    public void addViewControllers(ViewControllerRegistry registry) {
        registry.addViewController("/oidc/callback").setViewName("forward:/index.html");
    }
}

@RestController
class BrowserConfigController {
    private final ClinicalSettings settings;
    private final String issuer;

    BrowserConfigController(ClinicalSettings settings,
                            @Value("${spring.security.oauth2.resourceserver.jwt.issuer-uri}") String issuer) {
        this.settings = settings;
        this.issuer = issuer;
    }

    @GetMapping(value = "/api/config", produces = "application/json")
    BrowserConfig browserConfig() {
        return new BrowserConfig(issuer, settings.clientId(), settings.publicOrigin(),
                settings.publicOrigin() + "/oidc/callback", settings.apiAudience(),
                settings.viewerRole(), settings.clinicianRole());
    }

    record BrowserConfig(String issuer, String clientId, String publicOrigin, String redirectUri,
                         String audience, String viewerRole, String clinicianRole) {}
}
