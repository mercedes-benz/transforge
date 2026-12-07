// Defines the clinical API error body.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import org.springframework.http.HttpStatus;

final class ApiProblem extends RuntimeException {
    private final HttpStatus status;

    private ApiProblem(HttpStatus status, String message) {
        super(message);
        this.status = status;
    }

    HttpStatus status() {
        return status;
    }

    static ApiProblem invalid(String message) {
        return new ApiProblem(HttpStatus.BAD_REQUEST, message);
    }

    static ApiProblem missing(String message) {
        return new ApiProblem(HttpStatus.NOT_FOUND, message);
    }
}
