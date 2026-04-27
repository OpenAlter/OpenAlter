// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Ambient module declaration for keytar (optional dependency).
 * keytar may not be installed — MasterKeyProvider handles this gracefully
 * via try/catch around dynamic import.
 */
declare module "keytar" {
    export function getPassword(
        service: string,
        account: string,
    ): Promise<string | null>;
    export function setPassword(
        service: string,
        account: string,
        password: string,
    ): Promise<void>;
    export function deletePassword(
        service: string,
        account: string,
    ): Promise<boolean>;
}
