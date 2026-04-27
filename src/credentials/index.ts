// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 — Credential System Barrel Export
 *
 * @module credentials
 */

// Types and schemas
export type {
    CredentialType,
    CredentialStatus,
    CredentialConsumer,
    CredentialSummary,
    CredentialRecord,
    CredentialStore,
} from "./types.js";

export {
    CredentialEntrySchema,
    CredentialStoreSchema,
    SCOPE_MATRIX,
    CredentialScopeError,
    DecryptionError,
    CredentialStoreCorruptError,
} from "./types.js";

// Crypto primitives
export { deriveKey, encrypt, decrypt } from "./crypto.js";

// Master key provider
export type { MasterKeyProvider, MasterKeyProviderOptions } from "./master_key_provider.js";
export { createMasterKeyProvider } from "./master_key_provider.js";

// Credential manager
export type { CredentialManagerOptions } from "./manager.js";
export { CredentialManager } from "./manager.js";

// IPC delivery
export { prepareCredentialsForIPC, handleCredentialExpired } from "./ipc_delivery.js";

// Twitter validator
export type { TwitterValidationResult } from "./twitter_validator.js";
export { validateTwitterSession } from "./twitter_validator.js";

// Re-auth flow
export type { ReauthResult, ReauthFlowOptions } from "./reauth_flow.js";
export { startReauthFlow } from "./reauth_flow.js";
