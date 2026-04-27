// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

// Mock scraper: sends 1 heartbeat, then hangs forever (waits on stdin)
"use strict";

const heartbeat = JSON.stringify({
    type: "heartbeat",
    ts: "2026-01-01T00:00:00Z",
});

process.stdout.write(heartbeat + "\n");

// Hang: keep the process alive without sending anything
// The heartbeat timeout will trigger and kill this process
setInterval(() => { }, 60_000);
