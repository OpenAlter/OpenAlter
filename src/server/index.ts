// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 3 — Server Module Barrel Exports
 * @module server
 */

export { createApp } from "./app.js";
export { ApiError, errorHandler } from "./errors.js";
export { authMiddleware } from "./auth.js";
export { requestLogger } from "./request_logger.js";
export type { AppDependencies } from "./types.js";
