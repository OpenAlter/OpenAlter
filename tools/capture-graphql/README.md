<!--
SPDX-FileCopyrightText: 2026 The OpenAlter Authors

SPDX-License-Identifier: Apache-2.0
-->

# capture-graphql

Playwright-based capture of Twitter/X GraphQL responses.

## When to use

Run this when the scraper starts returning empty results or fails to
parse posts. X rotates GraphQL response schemas periodically; a fresh
capture lets you update the scraper's fixtures and response handler.

## Usage

```sh
npx tsx tools/capture-graphql/capture.ts
```

What happens:

1. A Chrome window opens at `twitter.com/login`.
2. You log in manually (password, 2FA, whatever X throws at you).
3. The script scrolls the home timeline to trigger `HomeTimeline` GraphQL calls.
4. It clicks the first tweet to trigger a `TweetDetail` GraphQL call.
5. Both JSON dumps are written to `./graphql-dumps/` (gitignored).
6. The browser closes.

## Output

- `./graphql-dumps/HomeTimeline.json`
- `./graphql-dumps/TweetDetail.json`

Feed these dumps into the scraper adapter's fixture updater. Promote any
dumps that become reference fixtures to `scraper/fixtures/`.
