# Integrate with the Argus API

Use the [OpenAPI contract](openapi.yaml) for request fields, response shapes and status codes. The local API listens on port 3000 by default. Swagger UI and JSON are available at `/api/v1/docs` and `/api/v1/openapi.json`. Development enables them by default. Set `API_DOCS_ENABLED=false` to disable them, or explicitly opt in with `API_DOCS_ENABLED=true` in production. Nginx forwards both paths on its configured proxy port.

Run `pnpm --filter @argus/api run docs:check` to validate the canonical YAML and check its generated request schemas against Zod. After editing a Zod contract, use `pnpm --filter @argus/api run docs:sync`, review the changes to the YAML, and rebuild. Swagger assets are bundled locally. The interactive UI sends requests to the selected API server, so use a disposable account and monitors when trying write operations.

## Requests, cookies and errors

Send an access token as `Authorization: Bearer <access-token>`, and hold it in memory. The default lifetime is 900 seconds and is configurable. Argus checks the account authentication version on every authenticated request. A successful password reset invalidates prior access tokens and all refresh sessions.

Use `credentials: "include"` for login, Google challenge and sign-in, refresh and logout. Those routes require `Content-Type: application/json` and exactly one Origin matching `FRONTEND_ORIGIN`. The browser supplies Origin. Use the configured frontend origin when trying cookie-based requests. The Swagger page itself has a different origin when the local API and frontend listen on different ports.

The browser stores the HttpOnly `argus_refresh_token` cookie. It is SameSite=Lax, scoped to `/api/v1/auth` and Secure in production. Keep the production frontend and API on the same site over HTTPS. The exact-Origin check and JSON requirement protect cookie-authenticated routes. Bearer-only calls such as monitor or dashboard requests can omit browser credentials.

```js
const apiOrigin = "" // Same-origin requests through Vite or production Nginx.

async function api(path, { method = "GET", body, token, cookies = false } = {}) {
  const headers = {}
  if (body !== undefined) headers["Content-Type"] = "application/json"
  if (token) headers.Authorization = `Bearer ${token}`

  const response = await fetch(apiOrigin + "/api/v1" + path, {
    method,
    headers,
    credentials: cookies ? "include" : "omit",
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  const value = response.headers.get("Content-Type")?.includes("application/json")
    ? await response.json()
    : undefined

  if (!response.ok) {
    throw Object.assign(new Error(value?.error ?? "unexpected_response"), {
      status: response.status,
      details: value?.details,
      availableFrom: value?.available_from,
      retryAfter: response.headers.get("Retry-After"),
      requestId: response.headers.get("X-Request-ID"),
    })
  }
  return value
}
```

Disable repeated submissions while writes or refresh are in flight. Preserve the user's form on recoverable errors and show empty results separately from loading and dependency errors.

| Response | Frontend behavior |
|---|---|
| 400 validation or invalid challenge | Map validation details to known fields. An entry with a null field belongs at form level. A malformed body can return an error without details. |
| 401 | Show invalid credentials for login. On a protected read, attempt one serialized refresh. Return to sign-in if refresh fails. |
| 403 `origin_not_allowed` | Verify the frontend origin and deployment configuration. |
| 404 | Treat the item as missing or inaccessible. |
| 409 | Show the appropriate existing-account or monitor-limit message. |
| 413 or 415 | Check payload size, content type and encoding. The proxy can return a non-JSON error page. |
| 422 `raw_history_unavailable` | Offer analytics for aggregate data, or request a fresh raw range using `available_from` as the earliest start. |
| 429 | Honor the `Retry-After` seconds when supplied. `signup_otp_attempts_exhausted` requires a fresh challenge. |
| 500 or 503 | Show that the operation is temporarily unavailable and retain the request ID for support. Use bounded retry with jitter for reads. |

## Register with an email challenge

Request a signup challenge for the user's address. The 202 response includes `challengeId`, `expiresInSeconds` and `resendCooldownSeconds`. It represents request acceptance. Argus keeps account existence private and applies provider and recipient rules.

For signup and password reset, use the longer of `resendCooldownSeconds` and the optional `Retry-After` header on a 202 response. The third request within an hour can extend the wait. A 429 on resend leaves the current challenge available for verification until it expires.

```js
const challenge = await api("/auth/signup/request-otp", {
  method: "POST", body: { email },
})

await api("/auth/signup", {
  method: "POST",
  body: { name, email, password, challengeId: challenge.challengeId, otp: codeFromEmail },
})
```

Use the same email for issuance and verification. Argus trims and lowercases it. Accept a six-digit string and preserve leading zeroes. Signup and reset have separate challenge purposes. Each code lasts ten minutes and allows up to five incorrect attempts. Start the resend timer from the response and use the newest challenge ID after a resend. The combined signup/reset issuance budget defaults to 30 per day. Signup creates a verified user with HTTP 201. Proceed to sign-in for a session.

## Login, refresh and Google sign-in

```js
const { accessToken, user } = await api("/auth/login", {
  method: "POST", cookies: true, body: { email, password },
})

const refresh = await api("/auth/refresh", {
  method: "POST", cookies: true, body: {},
})

await api("/auth/logout", { method: "POST", cookies: true, body: {} })
```

A refresh rotates the cookie and returns an access token. The original session has a seven-day absolute expiry. Share a single in-flight refresh between concurrent requests and coordinate tabs that share the cookie. Reusing a rotated cookie can revoke its session. Logout clears the cookie and revokes the current refresh session. Remove the in-memory access token locally on logout since an issued token may remain valid until expiration.

Google sign-in requires a configured Google client ID. Post empty JSON to `/auth/google/challenge` with credentials and pass the returned nonce into Google Identity Services. Post the resulting Google ID credential as `{ credential }` to `/auth/google` with credentials. The original HttpOnly challenge cookie must accompany that request. The challenge lasts five minutes and is consumed once. A rejected Google credential requires a fresh challenge. A 409 identifies an existing account with no matching Google identity.

Use the same web client ID for browser sign-in and API audience checks. Argus verifies the Google claim but leaves `email_verified_at` unset for a new Google-only account. Incident email requires an Argus-verified recipient. Password recovery requires a verified password account. See the [deployment guide](deployment.md) for provider setup.

## Reset a password

```js
const reset = await api("/auth/forgot-password", {
  method: "POST", body: { email },
})

await api("/auth/reset-password", {
  method: "POST",
  body: { email, challengeId: reset.challengeId, otp: codeFromEmail, newPassword },
})
```

Show the same instructions after every accepted forgot-password request. The response does not establish that the address has an eligible account. On HTTP 204, clear local authentication state and take the user to login. A newly chosen password must contain 15–128 Unicode characters. Never log passwords, codes, credentials or access tokens.

## Create and manage a monitor

```js
const monitor = await api("/monitors", {
  method: "POST", token: accessToken,
  body: { name: "Website health", url: "https://status.example.test/health", interval_seconds: 60 },
})
```

Supply a publicly reachable destination you own when running a real monitor. For the monitor list, start with `?limit=20&offset=0`, then advance the offset by the number of items returned. A short page indicates the end at the time of the query. The list has no total count. Reset to the first page after changes that affect listing order.

Use `PATCH /api/v1/monitors/{monitorId}` for configuration. Post empty JSON to the `pause` or `resume` action. Delete returns 204. History and analytics remain accessible to the monitor owner within the applicable retention policy.

## Dashboard and monitor analytics

```js
const overview = await api("/dashboard/overview?range=24h", { token: accessToken })
const trends = await api("/monitors/" + monitor.id + "/analytics?range=7d", {
  token: accessToken,
})
```

Dashboard ranges are `1h`, `24h`, `7d`, and `30d`. The `1h` range uses five-minute buckets when raw checks cover the window.

Display counts as recorded observations. Uptime is successful checks divided by total checks, times 100. Latency statistics only include successful checks with non-null response times. Dashboard uptime and mean latency weight each recorded check or sample. Label unavailable percentages and latency values as unavailable. Empty buckets have zero counts and null measurements. Missed check slots are not included in recorded check counts.

Render the service's effective `from`, `to` and `bucket`. A request overlapping archived data uses UTC daily buckets and excludes a partial archived start day. `raw_available_from` gives the raw cutoff, or null if no cutoff has been recorded. Summary percentiles and monitor status-code distribution are null for windows that include archived time. Fully raw monitor buckets can still report exact P95 if they contain eligible samples. Raw checks default to seven days and daily rollups to 90 days. The API ranges support up to 30 days. [Retention and time alignment](retention-operations.md)

## Raw checks, incidents and notification history

```js
const checks = await api("/monitors/" + monitor.id + "/checks?limit=20", {
  token: accessToken,
})
const notifications = await api("/notifications?monitor_id=" + monitor.id, {
  token: accessToken,
})
```

Check history uses `scheduled_at` and notification history uses `created_at`. Both use an inclusive start, exclusive end, a default 24-hour window and a maximum width of 30 days. Timestamps accept up to six fractional digits and normalize to UTC. Keep check IDs and response byte counts as strings.

Follow each list's opaque `next_cursor` via `URLSearchParams` until the server returns null. For the next page send the cursor alone, or repeat exactly the same filters and limit. Start a new first-page request when the filters change. Keep list and next-page loading indicators separate and prevent obsolete requests from replacing results for newer filters.

The dashboard exposes `incident_summary` and up to five `recent_incidents`. Current open counts include older open incidents. Recovery counts include only incidents closed with `RECOVERED` in the selected interval. Notification history can filter by `incident_id`, `monitor_id`, `status`, `event_type` or `channel`. Use `GET /api/v1/notifications/{notificationId}` for the `delivery_uncertain` flag and safe delivery details. Label `SENT` as accepted by the provider. The API has no separate endpoint for paginating incidents.

## Contract coverage and maintenance

The contract lists 33 operations across 25 paths, including 26 product operations, five explicitly registered authentication preflights, and the two documentation endpoints. Swagger's local asset paths, Express's implicit HEAD handling, and middleware-generated preflights are outside the API contract. Scheduler, outbox and worker operations run outside HTTP.

The build validates OpenAPI 3.1 and compares the generated request schemas against Zod. The tests compare methods and mounted paths against the actual Express router. They check documentation availability and verify that static assets, the spec and Helmet headers work together.

Files added or changed for the documentation work

- Contract and guides — `docs/openapi.yaml`, `docs/api-guide.md`, `docs/deployment.md`.
- API — `apps/api/package.json`, `apps/api/scripts/openapi.mjs`, `apps/api/src/app.ts`, `apps/api/src/config/env.ts`, `apps/api/src/modules/docs/docs.routes.ts`, `apps/api/src/modules/docs/openapi.schemas.ts`, `apps/api/src/modules/auth/auth.schemas.ts`, `apps/api/src/modules/monitor/monitor.schemas.ts`, `apps/api/tests/unit/openapi.test.ts`.
- Build and deployment — `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `Dockerfile`, `.dockerignore`, `compose.production.yml`, `.env.example`, `.env.production.example`.
