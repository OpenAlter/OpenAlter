// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 3 — API Error + Error Handler
 *
 * Structured error class with machine-readable codes and
 * Express error handler middleware.
 *
 * @module server/errors
 */

import type { Request, Response, NextFunction } from "express";

// ============================================================
// ApiError Class
// ============================================================

export class ApiError extends Error {
    constructor(
        public readonly statusCode: number,
        public readonly code: string,
        message: string,
        public readonly details?: unknown,
    ) {
        super(message);
        this.name = "ApiError";
    }

    toJSON(): { error: string; message: string; details?: unknown } {
        return {
            error: this.code,
            message: this.message,
            ...(this.details !== undefined && { details: this.details }),
        };
    }

    // ── Factory methods ───────────────────────────────────

    static badRequest(message: string, details?: unknown): ApiError {
        return new ApiError(400, "VALIDATION_ERROR", message, details);
    }

    static unauthorized(message = "Missing or invalid Bearer token"): ApiError {
        return new ApiError(401, "UNAUTHORIZED", message);
    }

    static notFound(message = "Resource not found"): ApiError {
        return new ApiError(404, "NOT_FOUND", message);
    }

    static conflict(message: string): ApiError {
        return new ApiError(409, "CONFLICT", message);
    }

    static internal(message = "Internal server error"): ApiError {
        return new ApiError(500, "INTERNAL", message);
    }
}

// ============================================================
// Error Handler Middleware
// ============================================================

/**
 * Express error handler middleware.
 * MUST have 4 parameters — Express identifies error handlers by arity.
 */
export function errorHandler(
    err: Error,
    _req: Request,
    res: Response,
    _next: NextFunction,
): void {
    // ApiError — structured, expected
    if (err instanceof ApiError) {
        res.status(err.statusCode).json(err.toJSON());
        return;
    }

    // JSON parse error (from express.json middleware)
    const errWithType = err as Error & { type?: string; status?: number };
    if (errWithType.type === "entity.parse.failed") {
        res.status(400).json({
            error: "VALIDATION_ERROR",
            message: "Invalid JSON in request body",
        });
        return;
    }

    // Payload too large (from express.json limit)
    if (errWithType.type === "entity.too.large") {
        res.status(413).json({
            error: "PAYLOAD_TOO_LARGE",
            message: "Request body exceeds 1MB limit",
        });
        return;
    }

    // Unknown error — don't leak internals
    console.error("Unhandled error:", err);
    res.status(500).json({
        error: "INTERNAL",
        message: "Internal server error",
    });
}
