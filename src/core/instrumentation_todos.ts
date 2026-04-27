// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 4 Module 3 — Instrumentation TODO Stubs
 *
 * Documents the exact audit.log() calls that must be added when
 * these components are implemented. Each TODO includes the exact
 * audit parameters per Zadání #4.
 *
 * GREP TARGET: "AUDIT_TODO" to find all pending instrumentation points.
 *
 * @module core/instrumentation_todos
 */

// ═══════════════════════════════════════════════════════════════
// Point #5 — Credential decrypted
// Component: credential-manager (not yet implemented)
// ═══════════════════════════════════════════════════════════════
// AUDIT_TODO #5: When credential-manager is implemented, add:
//   audit.log("system", "credential_decrypted", platform, {
//       platform: string,        // e.g., "twitter", "reddit"
//       purpose: "scrape_cycle" | "login",
//       // ⚠️ NEVER log credential values — sanitizeMetadata is a
//       //    safety net, but callers MUST NOT pass them.
//   });

// ═══════════════════════════════════════════════════════════════
// Point #6 — Credential stored
// Component: credential-manager (not yet implemented)
// ═══════════════════════════════════════════════════════════════
// AUDIT_TODO #6: When credential-manager is implemented, add:
//   audit.log("operator", "credential_stored", platform, {
//       platform: string,
//       // ⚠️ NEVER log credential values.
//   });

// ═══════════════════════════════════════════════════════════════
// Point #9 — Login container started/stopped
// Component: headful-login (not yet implemented)
// ═══════════════════════════════════════════════════════════════
// AUDIT_TODO #9: When headful-login is implemented, add:
//   On start:
//     audit.log("system", "scraper_start", "login-container", {
//         platform: string,
//         headful: true,
//     });
//   On stop:
//     audit.log("system", "scraper_done", "login-container", {
//         platform: string,
//         success: boolean,
//         duration_ms: number,
//     });

// ═══════════════════════════════════════════════════════════════
// Point #13 — Health check completed
// Component: guardian/health (not yet implemented as standalone)
// ═══════════════════════════════════════════════════════════════
// AUDIT_TODO #13: When guardian/health module is implemented, add:
//   audit.log("system", "health_check_completed", "guardian", {
//       checks_passed: number,
//       checks_failed: number,
//       overall: "healthy" | "degraded" | "unhealthy",
//       // Recommend: state-change-only logging to avoid DB flooding.
//       // Only log when state CHANGES (healthy→degraded), not every check.
//   });

export {};
