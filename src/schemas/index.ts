// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

export {
    NormalizedPostSchema,
    type NormalizedPost,
    PlatformEnum,
    type Platform,
    MediaTypeEnum,
    type MediaType,
    AuthorSchema,
    ContentSchema,
    MediaSchema,
    MetricsSchema,
    TimestampsSchema,
} from "./normalized_post.js";

export {
    IpcScraperMessage,
    IpcDataMessage,
    IpcErrorMessage,
    IpcHeartbeatMessage,
    IpcDoneMessage,
} from "./ipc_messages.js";

export type {
    IpcScraperMessage as IpcScraperMessageType,
    IpcDataMessage as IpcDataMessageType,
    IpcErrorMessage as IpcErrorMessageType,
    IpcHeartbeatMessage as IpcHeartbeatMessageType,
    IpcDoneMessage as IpcDoneMessageType,
} from "./ipc_messages.js";
