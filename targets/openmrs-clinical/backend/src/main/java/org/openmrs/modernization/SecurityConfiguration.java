// Configures clinical backend security.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import jakarta.servlet.DispatcherType;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationConverter;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.AndRequestMatcher;
import org.springframework.security.web.util.matcher.DispatcherTypeRequestMatcher;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;

@Configuration(proxyBeanMethods = false)
class SecurityConfiguration {
    private static final String VIEWER = "ROLE_VIEWER";
    private static final String CLINICIAN = "ROLE_CLINICIAN";

    @Bean
    SecurityFilterChain clinicalSecurity(HttpSecurity http, ClinicalSettings settings) throws Exception {
        var paths = PathPatternRequestMatcher.withDefaults();
        return http
                .cors(Customizer.withDefaults())
                .csrf(AbstractHttpConfigurer::disable)
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .requestCache(AbstractHttpConfigurer::disable)
                .authorizeHttpRequests(auth -> auth
                        .requestMatchers(new AndRequestMatcher(new DispatcherTypeRequestMatcher(DispatcherType.ERROR),
                                paths.matcher("/error"))).permitAll()
                        .requestMatchers(paths.matcher(HttpMethod.GET, "/ws/fhir2/R4/metadata")).permitAll()
                        .requestMatchers(paths.matcher(HttpMethod.GET, "/oidc/callback")).permitAll()
                        .requestMatchers(paths.matcher(HttpMethod.GET, "/actuator/health"),
                                paths.matcher(HttpMethod.GET, "/api/config"),
                                paths.matcher(HttpMethod.GET, "/"), paths.matcher(HttpMethod.GET, "/index.html"),
                                paths.matcher(HttpMethod.GET, "/assets/**"),
                                paths.matcher(HttpMethod.GET, "/favicon.ico")).permitAll()
                        .requestMatchers(paths.matcher(HttpMethod.POST, "/ws/rest/v1/patient"),
                                paths.matcher(HttpMethod.POST, "/ws/rest/v1/encounter")).hasAuthority(CLINICIAN)
                        .requestMatchers(paths.matcher(HttpMethod.GET, "/ws/rest/v1/**"),
                                paths.matcher(HttpMethod.HEAD, "/ws/rest/v1/**"),
                                paths.matcher(HttpMethod.GET, "/ws/fhir2/R4/**"),
                                paths.matcher(HttpMethod.HEAD, "/ws/fhir2/R4/**")).hasAnyAuthority(VIEWER, CLINICIAN)
                        .anyRequest().denyAll())
                .oauth2ResourceServer(oauth -> oauth.jwt(jwt -> jwt.jwtAuthenticationConverter(realmRoles(settings))))
                .build();
    }

    private JwtAuthenticationConverter realmRoles(ClinicalSettings settings) {
        var converter = new JwtAuthenticationConverter();
        converter.setJwtGrantedAuthoritiesConverter(jwt -> {
            List<GrantedAuthority> authorities = new ArrayList<>();
            if (jwt.getClaims().get("realm_access") instanceof Map<?, ?> realm
                    && realm.get("roles") instanceof Collection<?> roles) {
                if (roles.contains(settings.viewerRole())) {
                    authorities.add(new SimpleGrantedAuthority(VIEWER));
                }
                if (roles.contains(settings.clinicianRole())) {
                    authorities.add(new SimpleGrantedAuthority(CLINICIAN));
                }
            }
            return authorities;
        });
        return converter;
    }

    @Bean
    UrlBasedCorsConfigurationSource corsConfigurationSource(ClinicalSettings settings) {
        var cors = new CorsConfiguration();
        cors.setAllowedOrigins(List.of(settings.publicOrigin()));
        cors.setAllowedMethods(List.of("GET", "HEAD", "POST"));
        cors.setAllowedHeaders(List.of("Authorization", "Content-Type", "Accept"));
        cors.setExposedHeaders(List.of("Location", "WWW-Authenticate"));
        var source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/api/config", cors);
        source.registerCorsConfiguration("/ws/**", cors);
        return source;
    }
}
