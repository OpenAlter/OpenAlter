// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import type { CredentialManager } from "../credentials/manager.js";

export type Platform = "twitter";

export function getConnectedPlatforms(creds: CredentialManager): readonly Platform[] {
    const connected: Platform[] = [];
    if (creds.getStatus("twitter_session") === "active") connected.push("twitter");
    return connected;
}

export function isAnyPlatformConnected(creds: CredentialManager): boolean {
    return getConnectedPlatforms(creds).length > 0;
}
