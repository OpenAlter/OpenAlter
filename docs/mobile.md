# Mobile bridge

Opt-in companion-app access to the curated feed, feedback, and quarantine
rescue. Transport is Tailscale; admin surface stays on loopback.

`mobile.enabled` defaults to `false`. Nothing in this document applies until
you flip it on and restart.

> **Building the client app?** See
> [mobile-app-scope.md](./mobile-app-scope.md) (cold-read contract) and
> [mobile-app-handoff.md](./mobile-app-handoff.md) (API reference + data
> models + platform notes). This doc is the *operator* view.

---

## 0. Known limitations (v1)

Things a client developer should plan around up front:

- **No push.** There is no APNs/FCM integration. Clients rely on foreground
  polling `/api/v1/mobile/ping` (cheap, returns `feedVersion`) and pull-to-refresh.
- **No outbound / compose.** Scopes are `mobile:read`, `mobile:feedback`,
  `mobile:rescue`. The phone cannot post, reply, or engage — that stays on
  the server via Guardian. Adding write paths requires a fresh scope review.
- **Token cache TTL is 60 s.** Revocation from the dashboard is immediate in
  the DB, but a token that was validated in the last minute can still succeed
  until its cache entry expires. Bound the window in threat models, don't
  design around sub-minute revocation.
- **Cold-start auth is ~200 ms.** First request after server restart, or
  first request from a device that's been idle ≥60 s, pays full bcrypt
  (cost 12). Subsequent requests inside the TTL are <1 ms. Treat the first
  request on foregrounding as slow.
- **Transport is Tailscale only.** No public ingress. The phone must be
  joined to the same tailnet. See §3.
- **IP guard is strict.** `/api/v1/pair` and all mobile-scoped paths reject
  any socket not in loopback (127/8) or CGNAT (100.64.0.0/10). Admin tokens
  bypass the guard; mobile tokens do not.

---

## 1. Threat model

**What Tailscale gives you**

- End-to-end WireGuard encryption between the server and the phone.
- No inbound port forwarding — the server has no open public ports.
- Mutual auth at the transport layer (device keys).

**What it does not give you**

- A compromised phone grants an attacker everything the mobile scopes grant
  (`mobile:read`, `mobile:feedback`, `mobile:rescue`). Revoke in the dashboard
  immediately if a device is lost.
- A compromised Tailscale / Headscale account lets an attacker join the
  tailnet. The ACL in §4 limits blast radius to the mobile port only.
- A compromised admin token (`server.api_token`) still owns the whole server.
  Mobile does not re-secure it; see "admin token blast radius" below.

### Cold-start / cache-miss cost

The token cache is in-memory only. Every entry has a 60 s TTL. The first
mobile request after a server restart — **or the first request from any
device that hasn't hit the API for ≥60 s** — pays full bcrypt (~200 ms at
cost 12). A user who foregrounds the app once per hour will hit this path
every time. Typical active usage (multiple requests inside 60 s) stays on the
hot path at <1 ms.

This is deliberate: the latency is paid in the auth layer before any business
logic runs, and the tight TTL bounds the window during which a revoked token
could still be served from cache. Don't be surprised by periodic 200 ms auth
log spikes.

### Admin token blast radius

The bearer in `config/operator.yaml` still carries `*` scope. When
`mobile.enabled: true` the admin token is reachable from **both** the
loopback listener and the Tailscale listener. Any tailnet node that the
Tailscale ACLs allow to reach the mobile port can, in principle, send the
admin token to it.

Mitigations:

1. The ACL snippet in §4 restricts `tag:phone` to `tag:openalter-server`
   on the **mobile port only**, not the whole admin surface.
2. If you want defense-in-depth, pick a `mobile.port` different from the
   loopback admin port; only advertise the mobile port over Tailscale.

---

## 2. Server setup

```sh
brew install tailscale              # or your platform's package
sudo tailscale up --ssh --advertise-tags=tag:openalter-server
tailscale ip -4                     # note the 100.x.y.z CGNAT address
```

Edit `config/operator.yaml`:

```yaml
mobile:
  enabled: true
  tailscale_interface_ip: "100.x.y.z"   # from `tailscale ip -4`
  port: 3847
  # other fields: see config/defaults; safe to leave at defaults.
```

Restart the server. The startup log should show two listeners:

```
[main] HTTP server listening on 127.0.0.1:3000
[main] Mobile listener on 100.x.y.z:3847
```

If it doesn't, `mobile.tailscale_interface_ip` is wrong or the interface
isn't up yet.

---

## 3. Phone setup

1. Install the Tailscale app on the phone; sign into the same tailnet.
2. Tag the phone `tag:phone` in the Tailscale admin console so the ACL in §4
   applies.
3. Install the OpenAlter companion app (Swift / Kotlin — see §8).

---

## 4. Tailscale ACL snippet

Paste into the Tailscale admin ACL editor:

```json
{
  "tagOwners": {
    "tag:openalter-server": ["autogroup:admin"],
    "tag:phone":              ["autogroup:admin"]
  },
  "acls": [
    {
      "action": "accept",
      "src":    ["tag:phone"],
      "dst":    ["tag:openalter-server:3847"]
    }
  ]
}
```

Phones get the mobile port and nothing else. The admin port stays
unreachable from the tailnet.

---

## 5. Pairing

Variant B — challenge-response. The token is generated on the server and
sent directly to the phone. It **never appears on the operator's terminal,
in shell history, in the IDE, or in server logs.**

```sh
npm run pair-device -- "iPhone"
# Optional:
#   --ttl 60   # days (default: mobile.default_token_ttl_days)
#   --cancel   # close any active pairing window
```

The CLI opens a 5-minute window and prints:

- a 6-digit challenge code,
- an ASCII QR encoding `openalter://pair?host=<tailscale_ip>:<port>&code=<6digits>`.

The phone app scans the QR (or the user types the code), POSTs
`{ code, device_name }` to `/api/v1/pair`, receives a fresh token, and stores
it in the Keychain / Keystore.

The window closes on first successful pair or when you Ctrl-C the CLI.

### Things that return errors

- `409 EBUSY` — another window is already active. Run
  `npm run pair-device -- --cancel` first.
- `409 ENAME` — an active (non-revoked) device already uses that name.
  Revoke it first, or pick a new name.

---

## 6. Rotation and revocation

### Rotation

Rotation is initiated by the admin (dashboard → **Mobile Devices** →
**Rotate**, or the same `pairing-window` endpoint with `mode: "rotate"`). It
opens a fresh challenge-response window. The new code is shown to the admin
on-screen.

**The admin delivers the code to the user out-of-band** (voice, in person,
SMS — anything the admin trusts). The code does *not* travel through any
endpoint reachable by the current mobile token. If the old token were
compromised, sending the rotation code over that same channel would hand the
attacker the new token too.

The phone's `/api/v1/mobile/ping` surfaces `rotationPending: true` (no
`rotationCode` field is ever returned). The app prompts the user to enter
the 6-digit code, then POSTs `/api/v1/pair` exactly like initial pairing —
but the server treats it as a rotation and:

- issues a new token on a new `deviceId`,
- sets the old row's `expires_at = min(old_expires_at, now + rotation_overlap_days)`,
  so the old token keeps working during the overlap window.

Scopes are inherited 1:1. Changing scopes is a separate admin action that
forces a rotate.

### Revocation

Dashboard → **Mobile Devices** → **Revoke**. Takes effect on the next
request (<100 ms): the `"revoked"` event invalidates every cache entry for
that device immediately.

The dashboard flags devices with `last_used_at` older than 30 days as
"unused" — review signal only, not an automatic revoke. Abandoned phones
are a common way tokens go stale without anyone noticing.

---

## 7. Privacy-purist alternatives

Tailscale's control plane is a SaaS. If you want full self-ownership:

| Option               | Client app          | Control plane   | Trade-off                                                                   |
| -------------------- | ------------------- | --------------- | --------------------------------------------------------------------------- |
| Tailscale (default)  | Official Tailscale  | tailscale.com   | Easiest. Coordination + MagicDNS + ACL UI "just work".                      |
| Headscale            | Official Tailscale  | self-hosted     | Same client, same UX. You run the coordinator. More moving parts.           |
| Raw WireGuard        | `wireguard` apps    | you, by hand    | No SaaS in the loop. You manage keys, peers, and NAT traversal yourself.    |

The server-side code is transport-agnostic: it binds a listener to the
interface you name in `mobile.tailscale_interface_ip`, whatever created that
interface. The ACL / routing / key-management story changes; the server
doesn't.

---

## 8. Client implementation notes

For whoever builds the Swift / Kotlin app:

### iOS

- Keychain storage: `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`.
- URL scheme: add `openalter://` to `CFBundleURLTypes` and list it in
  `LSApplicationQueriesSchemes` in `Info.plist`.
- QR scanning: `AVCaptureSession` or `VisionKit`'s `DataScannerViewController`.
- Background refresh: `BGAppRefreshTask` calling `/api/v1/mobile/feed_version`.

### Android

- Token storage: `EncryptedSharedPreferences` (AndroidKeyStore-backed).
- Intent filter for `openalter://` in `AndroidManifest.xml`.
- QR: `com.google.mlkit:barcode-scanning` or ZXing.
- Background refresh: `WorkManager` periodic worker calling `/feed_version`.

### Both

- Treat the token like a password. Never log it; strip it from crash
  reports; if the device is reported lost, revoke from the dashboard first,
  then wipe locally.
- On foreground, call `/api/v1/mobile/ping`. If `rotationPending: true`,
  prompt the user for the 6-digit code and POST to `/api/v1/pair`.

---

## 9. API surface (mobile scopes)

| Method | Path                                 | Scope                        | Notes                                      |
| ------ | ------------------------------------ | ---------------------------- | ------------------------------------------ |
| GET    | `/api/v1/feed?since=<N>`             | `admin` \| `mobile:read`     | Paginated envelope, 200/page, `nextSince`. |
| GET    | `/api/v1/feed/:id`                   | `admin` \| `mobile:read`     |                                            |
| POST   | `/api/v1/feed/:id/feedback`          | `admin` \| `mobile:feedback` | Mobile writes audit `mobile:<deviceId>`.   |
| GET    | `/api/v1/quarantine`                 | `admin` \| `mobile:read`     |                                            |
| POST   | `/api/v1/quarantine/:id/rescue`      | `admin` \| `mobile:rescue`   | Mobile writes audit `mobile:<deviceId>`.   |
| GET    | `/api/v1/mobile/ping`                | `admin` \| `mobile:read`     | Returns `feedVersion`, `rotationPending`.  |
| GET    | `/api/v1/mobile/feed_version`        | `admin` \| `mobile:read`     | Minimal body for background refresh.       |
| POST   | `/api/v1/pair`                       | — (unauth, IP-guarded)       | Only answers during an active window.      |

Admin-only routes (credentials, outbound, scheduler, system, values,
sources, mobile device management, pairing-window) reject any mobile token.

---

## 10. Explicitly out of scope (v1)

- Push notifications (APNs / FCM). Foreground ping + pull-to-refresh is
  sufficient for the read-heavy use case and avoids Apple / Google server
  dependencies.
- mTLS over Tailscale. WireGuard is already mutually authenticated at the
  transport layer; layering TLS adds latency without adding security.
- Mobile outbound ("quick compose"). Scope stays read + feedback + rescue;
  adding write paths requires a fresh scope review.

---

## 11. Sample payloads

Captured live from a paired device against a running server on
2026-04-19. Values vary; shapes are contract.

### `POST /api/v1/pair` → pairing success

```json
{
  "token": "6L-kBnEZRWpv_kSZMIj1L4TG3TK1rcFHCmhpTzmZtSQ",
  "deviceId": "539a65be-7182-40c2-a3f7-c3f36aa02e5c",
  "deviceName": "curl-smoke",
  "scopes": ["mobile:read", "mobile:feedback", "mobile:rescue"],
  "expiresAt": "2026-07-18T13:45:00.998Z"
}
```

Send the token as `Authorization: Bearer <token>` on every subsequent
request. Store it in the keychain / KeyStore — it's bearer-equivalent to
the device.

### `GET /api/v1/mobile/ping` — foreground heartbeat

```json
{
  "deviceId": "539a65be-7182-40c2-a3f7-c3f36aa02e5c",
  "deviceName": "curl-smoke",
  "scopes": ["mobile:read", "mobile:feedback", "mobile:rescue"],
  "serverTime": "2026-04-19T13:45:14.143Z",
  "feedVersion": 0,
  "expiresAt": "2026-07-18T13:45:00.998Z",
  "rotationPending": false
}
```

`feedVersion` is a monotonic integer; bump means new posts. `rotationPending: true`
means the server has issued a rotation and the client should call the rotate
flow (see §6). `expiresAt` lets the client warn the user before the token
TTL runs out.

### `GET /api/v1/mobile/feed_version` — minimal check

```json
{ "feedVersion": 0 }
```

Cheaper than `/ping`; use from a background refresh task to decide whether
a full `/feed` pull is worth doing.

### `GET /api/v1/feed?limit=20&page=1` — paginated feed

```json
{
  "data": [
    {
      "id": "tw-2045309037848272993",
      "platform": "twitter",
      "author": { "handle": "@elonmusk", "displayName": "Elon Musk" },
      "content": "Tesla engineering redesigned lithium refining from physics first principles",
      "contentLang": "en",
      "rawUrl": "https://twitter.com/elonmusk/status/2045309037848272993",
      "createdAt": "2026-04-18T01:10:49.000Z",
      "scrapedAt": "2026-04-18T17:56:32.971Z",
      "l2Category": "zprava",
      "l2Confidence": 0.9,
      "l3Relevance": 0.4,
      "l3Summary": "Tesla engineers reworked lithium refining process based on fundamental physics",
      "finalStatus": "shown",
      "feedback": null,
      "disagreementFlag": false,
      "hasDissentingView": false
    }
  ],
  "pagination": { "page": 1, "limit": 20, "total": 20, "total_pages": 1 }
}
```

`feedback` is `null` until the user acts on it. After a POST it becomes
`{ "action": "approve" | "reject", "note": string | null }`.

### `GET /api/v1/feed/:id` — single post detail

Same fields as the list row plus:

```json
{
  "data": {
    "…": "…all list fields…",
    "l1Passed": true,
    "l1Reason": null,
    "l2Sentiment": -0.2,
    "l3Reason": "The post mentions a specific technical achievement in the field of materials science, but lacks depth and context.",
    "mediaJson": null,
    "metricsLikes": 74582,
    "metricsReposts": 9338,
    "metricsReplies": 2736,
    "crossValidation": null,
    "dissentingView": null
  }
}
```

### `POST /api/v1/feed/:id/feedback` — submit feedback

**Request** body shape (not what the `/feedback` column above suggests —
the actual validator is `FeedbackBodySchema` in
[src/server/routes/validators.ts:39](../src/server/routes/validators.ts#L39)):

```json
{ "action": "approve", "note": "optional, ≤280 chars" }
```

`action` is `"approve" | "reject"`. `note` is optional free text, max 280
chars.

**Response** — `201` on first submission, `200` on update:

```json
{ "data": { "created": true, "action": "approve" } }
```

### `GET /api/v1/quarantine?limit=20&page=1` — quarantine list

```json
{
  "data": [
    {
      "id": 686,
      "post_id": "tw-2045840083211694534",
      "platform": "twitter",
      "author": { "handle": "@DudespostingWs", "displayName": "Dudes Posting Their W's" },
      "content": "…",
      "contentLang": "en",
      "rawUrl": "https://twitter.com/DudespostingWs/status/2045840083211694534",
      "postCreatedAt": "2026-04-19T12:21:00.000Z",
      "scrapedAt": "2026-04-19T13:28:55.562Z",
      "filterLevel": "L3",
      "rejectionReason": "below_threshold",
      "rejectionDetail": "Relevance: 0.00, Threshold: 0.3",
      "l2Category": "nazor",
      "l3Relevance": 0,
      "l3Summary": "…",
      "valuesApplied": null,
      "rescued": false,
      "rescuedAt": null,
      "createdAt": "2026-04-19T13:37:08.541Z"
    }
  ],
  "pagination": { "page": 1, "per_page": 20, "total": 357, "total_pages": 18 },
  "stats": {
    "total": 357,
    "by_level": { "L1": 1, "L2": 75, "L3": 281 },
    "by_reason": {
      "below_threshold": 281,
      "blocklist_keyword": 1,
      "engagement-farming": 3,
      "rage-bait": 8,
      "reklama": 64
    },
    "rescued_count": 0
  }
}
```

### `POST /api/v1/quarantine/:id/rescue` — rescue a quarantined post

Body is empty (`{}`). On success the post is moved into the feed and the
rescue is audit-logged.

### Error envelope

Every non-2xx response follows this shape (sometimes with a `details`
field for validation errors):

```json
{ "error": "VALIDATION_ERROR", "message": "Invalid feedback body", "details": { "fieldErrors": { "action": ["…"] } } }
```

Common codes: `FORBIDDEN` (scope or IP guard), `UNAUTHORIZED` (missing /
bad token), `NOT_FOUND`, `VALIDATION_ERROR`.
