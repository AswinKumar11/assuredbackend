# Worker app API: sign-in to Home

Reference for the endpoints the AssuredGig worker app calls, in the order a worker meets them:
sign in, keep the session alive, fill in the profile, then the Home screen. Each entry says what the
endpoint does, what to send, and what comes back. Sections 7 to 12 were built from
`backend_api_requirements.md`.

## The worker journey

| Step | Endpoint | Section |
|---|---|---|
| 1. Ask for a one-time code | `POST /v1/auth/otp/request` | 1 |
| 2. Sign in with the code | `POST /v1/auth/otp/verify` | 2 |
| 3. Renew the session | `POST /v1/auth/refresh` | 3 |
| 4. Read the profile | `GET /v1/workers/me` | 5 |
| 5. Fill it in | `PATCH /v1/workers/me` | 6 |
| 6. Load Home | `GET /v1/shifts`, `GET /v1/config` | 7, 9 |
| 7. Reply to an offer | `POST /v1/offers/{id}/accept` or `/decline` | 10, 11 |
| 8. Answer the attendance prompt | `POST /v1/bookings/{id}/confirmation` | 12 |
| 9. Look back | `GET /v1/workers/me/history` | 8 |
| 10. Sign out | `POST /v1/auth/logout` | 4 |

## Conventions

| Topic | Rule |
|---|---|
| Base path | `/v1` (URI versioning) |
| Auth | `Authorization: Bearer <access token>` on every endpoint except the three public ones in sections 1 to 3. Worker role only, except `GET /v1/config`, which ops can also call |
| Writes | Sections 4, 6, 10, 11 and 12 require an `Idempotency-Key` header (a UUID). The same key replays the stored result. A missing key is `400 VALIDATION_FAILED` |
| Timestamps | ISO-8601 with an explicit `+05:30` offset, never a bare local time |
| Money | Integer paise: `65000` is ₹650 |
| Language | Labels come back in the worker's `languagePref`. `ta` gets Tamil. Any other value falls back to English |
| Errors | `{ "code": "…", "message": "…", "requestId": "…", "details": {…} }`. Clients switch on `code`, never on `message` |
| Privacy | An offer or open job never carries a venue name, address or coordinates. A booking does, after acceptance |

Error shape example:

```json
{ "code": "SEAT_FILLED", "message": "This seat has already been filled", "requestId": "req-7" }
```

---

## 1. `POST /v1/auth/otp/request`

**What it does.** Sends a one-time code by SMS to a worker's phone. Public. Any earlier unused code
for that phone stops working. Requests are rate limited per phone and per IP address per hour, with
the limits in config. The response never contains the code.

**Request**

```
POST /v1/auth/otp/request
Content-Type: application/json
```

```json
{ "phone": "+919876543210" }
```

`phone` must be E.164: a `+`, a non-zero digit, then 7 to 14 more digits.

**Response 201**

```json
{ "expiresInSeconds": 300 }
```

**Errors**

| Status | `code` | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | `phone` is not E.164, or there are unknown fields |
| 429 | `RATE_LIMITED` | Too many codes asked for this phone or from this IP |

---

## 2. `POST /v1/auth/otp/verify`

**What it does.** Exchanges the code for a session. Public. The first successful verification for a
phone creates the worker, with status `PENDING_VETTING`. Signing in on a new device ends the
worker's session on the old one, so a worker has one live device at a time. A code can be used once
and expires after `expiresInSeconds`.

**Request**

```
POST /v1/auth/otp/verify
Content-Type: application/json
```

```json
{ "phone": "+919876543210", "code": "123456", "deviceId": "android-7f3a91c2e8b4" }
```

`deviceId` is a stable per-installation identifier, 8 to 128 characters. The refresh token is bound
to it.

**Response 201**

```json
{
  "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9…",
  "refreshToken": "q3Zk0Yb1…",
  "expiresIn": 900,
  "workerId": "5e2c1f7a-98b3-4c0d-a1de-3f6b7c8d9e01",
  "status": "PENDING_VETTING",
  "isNewWorker": true,
  "profileComplete": false
}
```

| Field | Meaning |
|---|---|
| `expiresIn` | Seconds the access token stays valid, 900 by default |
| `status` | The worker's status: `PENDING_VETTING`, `VETTED`, `SUSPENDED` or `DEACTIVATED` |
| `isNewWorker` | `true` on the first sign-in for this phone |
| `profileComplete` | Same rule as `GET /v1/workers/me`: name, at least one role and a home location |

**Errors**

| Status | `code` | When |
|---|---|---|
| 422 | `INVALID_CODE` | Wrong, expired or already used code, or no code was requested |
| 429 | `RATE_LIMITED` | Too many wrong attempts on this code. Ask for a new one |
| 400 | `VALIDATION_FAILED` | Malformed phone, code or `deviceId` |

---

## 3. `POST /v1/auth/refresh`

**What it does.** Swaps a refresh token for a new access token and a new refresh token. Public.
Refresh tokens are single use and last 30 days. Use the newest one every time.

- Presenting an already-rotated token ends the whole session family, because a reused token means it
  leaked.
- A token presented with a different `deviceId` also ends the family.
- A token revoked because the worker signed in elsewhere returns `SESSION_SUPERSEDED`. The app shows
  "signed in on another phone".

**Request**

```
POST /v1/auth/refresh
Content-Type: application/json
```

```json
{ "refreshToken": "q3Zk0Yb1…", "deviceId": "android-7f3a91c2e8b4" }
```

**Response 201**

```json
{ "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9…", "refreshToken": "n8Vt2Lc4…", "expiresIn": 900 }
```

**Errors**

| Status | `code` | When |
|---|---|---|
| 401 | `UNAUTHENTICATED` | The refresh token is unknown or expired |
| 401 | `SESSION_SUPERSEDED` | The token was revoked, reused, or presented from another device. Sign in again |
| 400 | `VALIDATION_FAILED` | Malformed body |

---

## 4. `POST /v1/auth/logout`

**What it does.** Revokes every session the signed-in worker has. Any refresh token they hold stops
working.

**Request**

```
POST /v1/auth/logout
Authorization: Bearer <token>
Idempotency-Key: 4d1b9e60-7a2c-4f35-b8e1-0c93a5d7f214
```

No body.

**Response 201**

```json
{ "status": "ok" }
```

**Errors.** `401 UNAUTHENTICATED` without a valid session. `400 VALIDATION_FAILED` without an
`Idempotency-Key`.

---

## 5. `GET /v1/workers/me`

**What it does.** Returns the signed-in worker's profile, and whether it is complete enough for the
worker to be shortlisted for shifts. A worker can only ever address themselves: the id comes from
the token, never from the path.

**Request**

```
GET /v1/workers/me
Authorization: Bearer <token>
```

**Response 200**

```json
{
  "id": "5e2c1f7a-98b3-4c0d-a1de-3f6b7c8d9e01",
  "phone": "+919876543210",
  "name": "Murugan S",
  "status": "PENDING_VETTING",
  "languagePref": "ta",
  "roles": ["KITCHEN_HELPER", "EVENT_SERVICE"],
  "homeAreaLabel": "Nagercoil",
  "homeLat": 8.1833,
  "homeLng": 77.4119,
  "travelDistanceKm": 10,
  "availability": [{ "dayOfWeek": 1, "startTime": "09:00", "endTime": "18:00" }],
  "profilePhotoKey": null,
  "profileComplete": true,
  "missingFields": []
}
```

`profileComplete` is `true` when the worker has a name, at least one role and a home location.
`missingFields` lists what is still absent, as any of `name`, `roles` and `homeArea`, so the app can
route straight to them. `languagePref` is `en` for a new worker.

**Not yet returned.** `createdAt`, which the app's vetting card wants. Add it when that screen is
built.

**Errors.** `401 UNAUTHENTICATED`. `404 NOT_FOUND` if the worker row was deleted.

---

## 6. `PATCH /v1/workers/me`

**What it does.** Creates or updates the profile. Every field is optional, and only the fields sent
are written, so a two-step profile flow cannot blank out what the first step saved. Fields the API
does not know are refused, not ignored.

**Request**

```
PATCH /v1/workers/me
Authorization: Bearer <token>
Idempotency-Key: 2f8a6d14-93be-4c57-a0e2-5b7c1d9e3f60
Content-Type: application/json
```

```json
{
  "name": "Murugan S",
  "languagePref": "ta",
  "roles": ["KITCHEN_HELPER"],
  "homeLat": 8.1833,
  "homeLng": 77.4119,
  "homeAreaLabel": "Nagercoil",
  "travelDistanceKm": 10,
  "availability": [{ "dayOfWeek": 1, "startTime": "09:00", "endTime": "18:00" }]
}
```

| Field | Rule |
|---|---|
| `name` | 2 to 80 characters |
| `languagePref` | One of `en`, `hi`, `ta`, `te`, `kn`, `mr`, `bn` |
| `roles` | 1 to 10 role codes |
| `homeLat`, `homeLng` | Valid coordinates. Send both or neither |
| `homeAreaLabel` | 2 to 120 characters |
| `travelDistanceKm` | 1 to 100 |
| `availability` | Up to 21 windows. `dayOfWeek` 0 (Sunday) to 6, `startTime` and `endTime` as `HH:MM` |
| `profilePhotoKey` | Object key from a profile-photo upload, up to 300 characters |

**Response 200.** The full profile, in the same shape as `GET /v1/workers/me`.

**Errors.** `400 VALIDATION_FAILED` for a bad value, an unknown field, only one of `homeLat` and
`homeLng`, or a missing `Idempotency-Key`. `401 UNAUTHENTICATED`.

---

## 7. `GET /v1/shifts`

**What it does.** One read for everything on Home: offers waiting for a reply, and booked shifts
from today (IST) onward. Past shifts are in history.

- Offers are `OFFERED` bookings whose reply time has not passed, on an open requirement that has
  not started. Soonest `replyBy` first. The offer `id` is the booking id; use it with the accept
  and decline endpoints.
- Bookings are accepted, confirmed, checked-in, checked-out or completed shifts that end today or
  later. Soonest `startsAt` first.
- `serverTime` is the server's clock. The app counts down from it, not from the phone.

**Request.** No body, no query.

```
GET /v1/shifts
Authorization: Bearer <token>
```

**Response 200**

```json
{
  "serverTime": "2026-11-18T10:48:00+05:30",
  "offers": [
    {
      "id": "7c0e6a52-3c1f-4d0e-9a52-0a1c5d1f2b11",
      "roleCode": "EVENT_SERVICE",
      "roleLabel": "Event and wedding service",
      "areaLabel": "Anna Nagar",
      "startsAt": "2026-11-19T05:30:00+05:30",
      "endsAt": "2026-11-19T13:30:00+05:30",
      "payPaise": 75000,
      "replyBy": "2026-11-18T20:00:00+05:30",
      "headcountBooked": 5,
      "shiftLength": "FULL_DAY",
      "verifiedVenue": true,
      "womenFlag": null,
      "requirements": ["Black trousers", "White shirt"],
      "transportTerms": null
    }
  ],
  "bookings": [
    {
      "id": "b41a0c3e-5d2a-4a7e-8f10-6b0d9e3c1a42",
      "roleCode": "KITCHEN_HELPER",
      "roleLabel": "Kitchen helper",
      "areaLabel": "Kottar",
      "venueName": "Hotel Saravana",
      "venueLat": 8.1781,
      "venueLng": 77.4345,
      "distanceKm": 5.2,
      "startsAt": "2026-11-18T11:00:00+05:30",
      "endsAt": "2026-11-18T19:00:00+05:30",
      "payPaise": 65000,
      "phase": "CHECK_IN_OPEN",
      "confirmation": "CONFIRMED",
      "confirmFrom": "2026-11-17T18:00:00+05:30",
      "checkedInAt": null,
      "checkedOutAt": null
    }
  ]
}
```

**Field notes**

| Field | Meaning |
|---|---|
| `areaLabel` | The company's area label in the worker's language. Falls back to district, then state, then an empty string. Never an address |
| `headcountBooked` | Other workers already holding a seat on the same requirement |
| `shiftLength` | `SHORT` for four hours or less, otherwise `FULL_DAY` |
| `womenFlag` | `WOMEN_ONLY`, `WOMEN_PREFERRED` or `null`. Only as the business set it |
| `distanceKm` | Straight-line distance from the worker's home to the venue, one decimal. `null` if the worker has no home location |
| `phase` | `UPCOMING`, `CONFIRM_DUE`, `CHECK_IN_OPEN`, `ACTIVE`, `COMPLETE`. See below |
| `confirmation` | `PENDING`, `CONFIRMED` or `DECLINED`. The worker's latest answer wins |
| `checkedInAt` / `checkedOutAt` | When the server believes the capture happened, from non-rejected attendance only |

**Phase rules.** `CHECKED_IN` is `ACTIVE`. `CHECKED_OUT` and `COMPLETED` are `COMPLETE`. Otherwise
`CHECK_IN_OPEN` from `checkInOpensMinutesBefore` before the start until the check-in window closes
after it, then `CONFIRM_DUE` once `confirmFrom` has passed with the confirmation still pending,
then `UPCOMING`.

**Errors.** `401 UNAUTHENTICATED` without a valid session.

---

## 8. `GET /v1/workers/me/history`

**What it does.** The worker's past shifts, newest first, paged by cursor.

- Included: completed and checked-out shifts that ended before today (IST), and every no-show,
  including today's.
- Left out: upcoming, cancelled, offered and other workers' bookings.
- `outcome` is `DISPUTED` while the booking has an open or in-review dispute, otherwise `NO_SHOW`
  or `COMPLETED`.
- `payPaise` is `null` for a no-show, a disputed shift, or a checked-out shift not yet settled.

**Request**

```
GET /v1/workers/me/history?limit=20&cursor=eyJzdGFydHNBdCI6…
Authorization: Bearer <token>
```

| Query | Type | Notes |
|---|---|---|
| `limit` | integer | 1 to 50, default 20 |
| `cursor` | string | The `nextCursor` of the previous page. Omit for the first page |

**Response 200**

```json
{
  "items": [
    {
      "id": "3901f0aa-12c4-4be0-8a17-9d4a1c7e5b01",
      "roleLabel": "Kitchen helper",
      "venueName": "Hotel Saravana",
      "startsAt": "2026-11-17T11:00:00+05:30",
      "endsAt": "2026-11-17T19:00:00+05:30",
      "outcome": "COMPLETED",
      "payPaise": 65000,
      "noShowReason": null
    },
    {
      "id": "3712c9d4-7e0b-4f6a-b3d2-0e8f5a6c9d02",
      "roleLabel": "Retail assistant",
      "venueName": "Metro Mart",
      "startsAt": "2026-11-08T10:00:00+05:30",
      "endsAt": "2026-11-08T20:00:00+05:30",
      "outcome": "NO_SHOW",
      "payPaise": null,
      "noShowReason": "No check-in recorded"
    }
  ],
  "nextCursor": "eyJzdGFydHNBdCI6IjIwMjYtMTEtMDhUMDQ6MzA6MDAuMDAwWiIsImlkIjoiMzcxMi4uLiJ9"
}
```

`nextCursor` is `null` on the last page. `noShowReason` is set only for a no-show, looked up by
`noShowReasonCode` in the `bookings.no_show_reasons` config in the worker's language. It falls back
to the booking event's text, then to the code.

**Errors.** `400 VALIDATION_FAILED` for a malformed cursor or a `limit` outside 1 to 50.
`401 UNAUTHENTICATED`.

---

## 9. `GET /v1/config`

**What it does.** The versioned, client-visible configuration: support contacts, feature flags,
attendance thresholds, the role list and the decline-reason list. The app fetches it on launch.
Anything ops has not set is left out, and the app hides the control that needs it.

**Request.** No body, no query.

```
GET /v1/config
Authorization: Bearer <token>
```

**Response 200**

```json
{
  "version": 12,
  "support": {
    "opsPhone": "+914652000000",
    "opsWhatsApp": "+914652000000",
    "womenSupportPhone": "+914652000001",
    "hoursLabel": "8 AM to 8 PM, every day"
  },
  "flags": {
    "reliability_visible": false,
    "rating_display_mode": "AGGREGATE",
    "docs_in_app": false,
    "crew_lead_enabled": false
  },
  "attendance": {
    "geofenceRadiusM": 150,
    "accuracyThresholdM": 100,
    "checkInOpensMinutesBefore": 30,
    "noShowGraceMinutes": 30,
    "checkOutGraceMinutes": 120
  },
  "roles": [{ "code": "KITCHEN_HELPER", "label": "Kitchen helper" }],
  "declineReasons": [
    { "code": "BUSY", "label": "Busy" },
    { "code": "TOO_FAR", "label": "Too far" }
  ]
}
```

**Field notes**

| Field | Source |
|---|---|
| `version` | Sum of config row versions plus the audit-row count. Rises on every ops change, flags included. Treat it as "changed", not as a counter you can interpret |
| `support.*` | Config keys `support.ops_phone`, `support.ops_whatsapp`, `support.women_phone`, `support.hours_label`. Each is omitted when unset. `hoursLabel` is stored as `{ "en": "…", "ta": "…" }` |
| `flags.reliability_visible` | Flag `flags.score_visible_to_worker` |
| `flags.docs_in_app` | Flag `flags.document_upload` |
| `flags.crew_lead_enabled` | Flag `flags.crew_lead` |
| `flags.rating_display_mode` | Config `ratings.display_mode`: `AGGREGATE`, `INDIVIDUAL` or `HIDDEN`. An unknown stored value is served as `AGGREGATE` |
| `attendance.*` | Config keys under `attendance.*`. `checkOutGraceMinutes` is the check-out window after the shift ends. The app uses these only to pick a message; the server re-checks every check-in |
| `roles` | Active rows of the `roles` table |
| `declineReasons` | Config `offers.decline_reasons`, a `{ CODE: { en, ta } }` map, sorted by code. Empty until product supplies the list |

**Errors.** `401 UNAUTHENTICATED`.

---

## 10. `POST /v1/offers/{offerId}/accept`

**What it does.** The worker takes an offer. The booking moves from `OFFERED` to `ACCEPTED`, and
the response is the booking with the venue revealed. The offer id is the id from `GET /v1/shifts`.

If two workers accept the same seat at the same moment, the database allows one. The other gets
`SEAT_FILLED`. Accepting an offer that is already accepted returns the booking again and creates
nothing new.

**Request**

```
POST /v1/offers/7c0e6a52-3c1f-4d0e-9a52-0a1c5d1f2b11/accept
Authorization: Bearer <token>
Idempotency-Key: 5b1f2c9e-8a14-4e0c-9d7e-31c6a8f0b2d4
```

No body.

**Response 200.** The booking, in the same shape as an entry in `bookings` from `GET /v1/shifts`:

```json
{
  "id": "7c0e6a52-3c1f-4d0e-9a52-0a1c5d1f2b11",
  "roleCode": "EVENT_SERVICE",
  "roleLabel": "Event and wedding service",
  "areaLabel": "Anna Nagar",
  "venueName": "Grand Palace Hall",
  "venueLat": 13.0850,
  "venueLng": 80.2101,
  "distanceKm": 4.1,
  "startsAt": "2026-11-19T05:30:00+05:30",
  "endsAt": "2026-11-19T13:30:00+05:30",
  "payPaise": 75000,
  "phase": "UPCOMING",
  "confirmation": "PENDING",
  "confirmFrom": null,
  "checkedInAt": null,
  "checkedOutAt": null
}
```

**Errors**

| Status | `code` | When |
|---|---|---|
| 403 | `NOT_VETTED` | The worker is not `VETTED` |
| 404 | `NOT_FOUND` | No such offer, or it belongs to another worker |
| 409 | `SEAT_FILLED` | Someone else took the seat |
| 409 | `OFFER_WITHDRAWN` | Ops pulled the offer, or the requirement was cancelled, completed or never opened |
| 409 | `OVERLAPPING_BOOKING` | The worker already has a shift that overlaps |
| 410 | `OFFER_EXPIRED` | The reply time passed, or the offer is marked expired |
| 400 | `VALIDATION_FAILED` | Missing `Idempotency-Key`, or the id is not a UUID |

---

## 11. `POST /v1/offers/{offerId}/decline`

**What it does.** The worker turns an offer down. The booking moves to `DECLINED`. The reason, if
given, is stored on the booking and in the audit event. Declining twice is a success and records
one event.

An accepted booking cannot be declined here. Cancelling one is a different action.

**Request**

```
POST /v1/offers/7c0e6a52-3c1f-4d0e-9a52-0a1c5d1f2b11/decline
Authorization: Bearer <token>
Idempotency-Key: 0e3a5c71-2b9d-4f18-a6c4-7d9e10b3f5a8
Content-Type: application/json
```

```json
{ "reasonCode": "TOO_FAR" }
```

The body is optional. `reasonCode` is `UPPER_SNAKE_CASE`, up to 40 characters. Once ops has set
`offers.decline_reasons`, it must be one of those codes. While that list is empty, any well-formed
code is accepted.

**Response 204.** No body.

**Errors**

| Status | `code` | When |
|---|---|---|
| 404 | `NOT_FOUND` | No such offer, or it belongs to another worker |
| 400 | `VALIDATION_FAILED` | Unknown or malformed `reasonCode`, missing `Idempotency-Key`, or the id is not a UUID |
| 409 | `OFFER_WITHDRAWN` | Ops pulled the offer, the requirement is gone, or the booking is already accepted |
| 410 | `OFFER_EXPIRED` | The reply time passed |

**Not built yet.** Ops is not notified when a worker declines. The event is in the audit trail
only, because the notifications module is a stub.

---

## 12. `POST /v1/bookings/{bookingId}/confirmation`

**What it does.** The worker answers the evening-before or morning-of "are you coming?" prompt.

- **YES** moves an `ACCEPTED` booking to `CONFIRMED` and records the answer.
- **NO** records the answer only. The booking stays as it is. A no is information for ops, not a
  cancellation.
- The worker can change their answer. The latest answer decides the `confirmation` value shown on
  Home. If a dispatch job already created the confirmation row, it is updated, not duplicated.

**Request**

```
POST /v1/bookings/b41a0c3e-5d2a-4a7e-8f10-6b0d9e3c1a42/confirmation
Authorization: Bearer <token>
Idempotency-Key: 9a7d3e52-61c8-4b0f-8e2a-c4d51f0a7b36
Content-Type: application/json
```

```json
{ "prompt": "EVENING", "answer": "YES" }
```

| Field | Values | Notes |
|---|---|---|
| `prompt` | `EVENING`, `MORNING` | Stored as `DAY_BEFORE` and `MORNING_OF` |
| `answer` | `YES`, `NO` | |

**Response 200.** The updated booking, in the same shape as an entry in `bookings` from
`GET /v1/shifts`:

```json
{
  "id": "b41a0c3e-5d2a-4a7e-8f10-6b0d9e3c1a42",
  "roleCode": "KITCHEN_HELPER",
  "roleLabel": "Kitchen helper",
  "areaLabel": "Kottar",
  "venueName": "Hotel Saravana",
  "venueLat": 8.1781,
  "venueLng": 77.4345,
  "distanceKm": 5.2,
  "startsAt": "2026-11-18T11:00:00+05:30",
  "endsAt": "2026-11-18T19:00:00+05:30",
  "payPaise": 65000,
  "phase": "UPCOMING",
  "confirmation": "CONFIRMED",
  "confirmFrom": "2026-11-17T18:00:00+05:30",
  "checkedInAt": null,
  "checkedOutAt": null
}
```

**Errors**

| Status | `code` | When |
|---|---|---|
| 409 | `ALREADY_CONFIRMED` | A repeated yes for the same prompt, or a yes after check-in. The app treats this as success |
| 409 | `SHIFT_CANCELLED` | Ops cancelled the booking, or the requirement is cancelled |
| 409 | `ILLEGAL_TRANSITION` | The booking is not accepted yet (still an offer), or a no after check-in |
| 404 | `NOT_FOUND` | No such booking, or it belongs to another worker |
| 400 | `VALIDATION_FAILED` | Unknown `prompt` or `answer`, missing `Idempotency-Key`, or the id is not a UUID |

**Not built yet.** Ops is not notified of a no, and nothing yet schedules or sends the evening and
morning prompts.

---

## Where the code is

| Endpoint | Code | End-to-end test |
|---|---|---|
| Sign-in, refresh, logout | `src/auth/` | `test/auth-profile.e2e-spec.ts` |
| Profile | `src/workers/workers.service.ts` | `test/auth-profile.e2e-spec.ts` |
| Shifts | `src/shifts/` | `test/shifts.e2e-spec.ts` |
| History | `src/workers/history.service.ts` | `test/history.e2e-spec.ts` |
| Config | `src/config/client-config.service.ts` | `test/config.e2e-spec.ts` |
| Accept, decline | `src/offers/` | `test/offers.e2e-spec.ts` |
| Confirmation | `src/confirmations/` | `test/confirmation.e2e-spec.ts` |

Swagger at the running server describes the same request and response shapes.
