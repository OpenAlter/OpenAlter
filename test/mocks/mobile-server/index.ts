// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Launches the mock server for local development.
 *
 * Run: `pnpm run mock:mobile` (port 3847 by default, override with MOCK_MOBILE_PORT).
 */

import { createMockApp, MOCK_PAIR_CODE } from "./app.js";

const PORT = Number(process.env.MOCK_MOBILE_PORT ?? 3847);
const HOST = "127.0.0.1";
const TICK_MS = Number(process.env.MOCK_FEED_VERSION_TICK_MS ?? 30_000);

const { app, stop } = createMockApp({
    feedVersionTickMs: TICK_MS,
    requestLog: true,
});

const server = app.listen(PORT, HOST, () => {
    console.log(`[mock] openalter mock mobile server on http://${HOST}:${PORT}`);
    console.log(`[mock] feedVersion ticks every ${TICK_MS} ms (0 = disabled)`);
    console.log(`[mock] pair with:`);
    console.log(`       curl -X POST http://${HOST}:${PORT}/api/v1/pair \\`);
    console.log(`            -H 'Content-Type: application/json' \\`);
    console.log(`            -d '{"code":"${MOCK_PAIR_CODE}","device_name":"dev"}'`);
});

function shutdown() {
    console.log("\n[mock] shutting down");
    stop();
    server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
