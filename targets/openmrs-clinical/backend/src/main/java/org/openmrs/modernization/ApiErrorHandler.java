// Maps clinical API exceptions to HTTP responses.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.ConstraintViolationException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.HttpMediaTypeNotAcceptableException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.annotation.HandlerMethodValidationException;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

import java.util.List;
import java.util.Map;

@RestControllerAdvice
class ApiErrorHandler {
    @ExceptionHandler(ApiProblem.class)
    ResponseEntity<?> handleApiProblem(ApiProblem problem, NativeWebRequest request) {
        String code = problem.status() == HttpStatus.NOT_FOUND ? "not-found" : "invalid";
        return errorResponse(problem.status(), code, problem.getMessage(), request);
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentNotValidException.class,
            MethodArgumentTypeMismatchException.class, HandlerMethodValidationException.class,
            ConstraintViolationException.class})
    ResponseEntity<?> handleInvalidInput(NativeWebRequest request) {
        return errorResponse(HttpStatus.BAD_REQUEST, "invalid", "Invalid request data", request);
    }

    @ExceptionHandler(DataIntegrityViolationException.class)
    ResponseEntity<?> handleWriteConflict(NativeWebRequest request) {
        return errorResponse(HttpStatus.CONFLICT, "conflict", "Write conflicts with existing data", request);
    }

    @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
    ResponseEntity<?> handleUnsupportedMediaType(NativeWebRequest request) {
        return errorResponse(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "not-supported", "Unsupported request content type", request);
    }

    @ExceptionHandler(HttpMediaTypeNotAcceptableException.class)
    ResponseEntity<Void> handleNotAcceptable() {
        return ResponseEntity.status(HttpStatus.NOT_ACCEPTABLE).build();
    }

    private ResponseEntity<?> errorResponse(HttpStatus status, String code, String message, NativeWebRequest request) {
        var servlet = request.getNativeRequest(HttpServletRequest.class);
        String path = servlet == null ? "" : servlet.getRequestURI().substring(servlet.getContextPath().length());
        if (path.startsWith(FhirController.BASE + "/")) {
            MediaType mediaType = FhirMediaTypes.selectErrorFormat(request);
            if (mediaType == null) {
                return ResponseEntity.status(HttpStatus.NOT_ACCEPTABLE).build();
            }
            return ResponseEntity.status(status).varyBy(HttpHeaders.ACCEPT).contentType(mediaType)
                    .body(Map.of("resourceType", "OperationOutcome",
                    "issue", List.of(Map.of("severity", "error", "code", code, "diagnostics", message))));
        }
        return ResponseEntity.status(status).contentType(MediaType.APPLICATION_JSON)
                .body(Map.of("error", Map.of("code", code, "message", message)));
    }
}
