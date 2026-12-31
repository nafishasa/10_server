# CareSync Backend (`10server`)

Express 5 + MongoDB REST API for CareSync. It handles departments, doctor search, slots, bookings, Stripe Checkout payments and PDF receipts, prescriptions, reviews, wishlists, admin operations, MongoDB aggregations, and the Google Gemini health assistant.

Better Auth itself runs in the Next.js frontend (`../10`). This server **never** handles passwords or auth cookies directly; it verifies Better Auth-issued JWTs against the frontend's JWKS endpoint and checks the live session and user documents in MongoDB.

## Architecture & Security

- **Entry point:** `index.js` validates required env vars, connects to MongoDB (`src/config/db.js`), runs non-destructive `ensureSeedData()`, and starts the Express app (`src/app.js`) locally. On Vercel serverless, `api/index.js` exports an Express handler (no `.listen()`) that runs the same lazy DB/seed initialization once per instance; `vercel.json` rewrites all paths to it.
- **JWT auth (`src/middleware/auth.js`)**
  - `requireAuth` verifies `Authorization: Bearer <jwt>` via `jose` `createRemoteJWKSet` against `<authOrigin>/api/auth/jwks` (`iss`/`aud` = frontend origin, EdDSA/RS256/ES256).
  - Requires `sub` (user id) and `sid` (session id), verifies an unexpired `sessions` document and an existing, non-suspended `users` document.
  - Returns **401** for missing/malformed/expired tokens or inactive sessions; **403** for insufficient role, unverified/suspended operator, or suspended account.
  - Role guards: `requireRole(...)`, `requireVerifiedOperator`.
- **Bookings & double-booking prevention**
  - Unique partial indexes on active slot reservations plus transactional/conditional slot status updates.
  - `src/services/booking.js` checks overlapping doctor time windows (`hasOverlap`) excluding the booking's own slot (`excludeSlotId`) so confirming a reservation does not conflict with itself.
- **Doctor search (`src/services/doctorService.js`)**
  - Compound MongoDB filters (search, specialty/department, fee range, rating, experience, verification, etc.), whitelisted sort, `.skip()` / `.limit()` pagination, and projection.
- **Aggregations (`src/services/analyticsService.js`)**
  - Real MongoDB aggregation pipelines using `$match`, `$group`, and `$project` for operator and admin analytics (revenue, paid transactions, visit statuses, user role counts, department breakdowns).
- **Payments & receipts**
  - Stripe Checkout session creation, session verification/fulfillment (`/api/payments/verify`), slot release on cancel/expire, and PDFKit receipts (`%PDF`) for verified paid payments.
  - Webhook route `/api/payments/webhook` uses raw body (`express.raw`) for Stripe signature verification and returns a safe **503** when `STRIPE_WEBHOOK_SECRET` is not configured.
- **Gemini AI (`src/services/ai.js`, `src/routes/ai.routes.js`)**
  - Public `POST /api/ai/chat` behind a dedicated rate limiter (30 requests/hour per IP).
  - Zod validation (`message` non-empty `min(1)`, optional bounded `history`), emergency keyword short-circuit before calling Gemini, multi-turn Gemini `contents` mapping, thought-part filtering, retries on `429`/`5xx`, and model fallback (`GEMINI_MODEL` or `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` → `gemini-3.5-flash`).
  - Strict system instruction (no diagnosis/prescribing) and enforced medical disclaimers. Upstream failures return a safe `502` without leaking provider internals.
- **Uploads:** `src/routes/upload.routes.js` uses `multer` memory storage and uploads images to imgbb using `IMAGE_BB`.

## API Route Groups

Mounted under `/api` (`src/app.js`), all behind Helmet, CORS allowlist, and an API rate limiter:

| Prefix | Resource |
| --- | --- |
| `/api/health` | Liveness/readiness + DB connectivity |
| `/api/auth` | `/me`, `/profile` updates, doctor profile updates (JWT protected) |
| `/api/departments` | Public list/detail + admin management |
| `/api/doctors` | Public filtered search, detail, reviews summary |
| `/api/slots` | Public availability for verified doctors + operator slot CRUD |
| `/api/appointments` | Booking creation, patient/operator lists, cancel, visit workflow |
| `/api/payments` | Checkout creation, verify, history, `/:id/receipt` PDF, admin list, `/webhook` |
| `/api/prescriptions` | Create/list prescriptions for completed visits |
| `/api/reviews` | Patient reviews + doctor rating aggregation update |
| `/api/wishlists` | Patient saved specialists |
| `/api/analytics` | `/operator` and `/admin` aggregation dashboards |
| `/api/admin` | Users, verifications, appointments moderation, departments |
| `/api/ai` | `POST /chat` (Gemini assistant) |
| `/api/upload` | Image upload to imgbb |

## Environment Variables (`.env`)

`src/config/env.js` loads `10server/.env` first and falls back to `../10/.env` **only** for `GOOGLE_GEMINI_API_KEY` and `BETTER_AUTH_URL` when missing. Secrets are never logged or copied into responses.

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONGO_URL` | Yes | MongoDB connection string (required by `validateRequiredEnv`) |
| `STRIPE_SECRET_KEY` | Yes | Stripe secret key (`sk_test_...` for testing) |
| `CORS_ORIGIN` | Yes | Allowed frontend origin (also used as Better Auth `authOrigin` for JWKS/`iss`/`aud`) |
| `CLIENT_URL` | Yes (for Checkout redirects) | Frontend URL used for Stripe success/cancel URLs |
| `PORT` | Optional (default `3001`) | Express listen port |
| `BETTER_AUTH_URL` | Optional on backend | Not used for JWT verification (JWKS origin `authOrigin` comes from `CORS_ORIGIN`, `CLIENT_URL`, or `../10/.env` `BETTER_AUTH_URL`); keep it pointing at `http://localhost:3000` if present to avoid confusion |
| `GOOGLE_GEMINI_API_KEY` | For AI chat | Google Gemini API key (`GOOGLE_API_KEY` also accepted) |
| `GEMINI_MODEL` | Optional | Overrides primary Gemini model (fallback models still apply) |
| `IMAGE_BB` | For image uploads | imgbb API key (`IMGBB_API_KEY` also accepted) |
| `STRIPE_WEBHOOK_SECRET` | Optional (`whsec_...`) | Enables signed `POST /api/payments/webhook`; unset returns safe `503` while `/api/payments/verify` fulfillment continues to work |

### Stripe webhook setup (optional locally)

Fulfillment already works via `/checkout/success` calling `/api/payments/verify`. To also test webhooks locally:

```bash
stripe listen --forward-to localhost:3001/api/payments/webhook
```

Copy the printed signing secret into `STRIPE_WEBHOOK_SECRET` in `10server/.env` and restart the server.

## Scripts

```bash
npm install
npm run dev          # node --watch index.js
npm start            # node index.js
npm test             # node --test tests/*.test.js (36 unit/HTTP/DB integration tests)
npm run make-admin -- <email>   # Promote an existing registered user to admin
```

`src/scripts/migrate-booking-indexes.js` is an optional maintenance script that checks/creates booking indexes safely (aborts on duplicate active data rather than deleting records).

## Tests

`npm test` uses Node's built-in `node:test` runner across `tests/`:

- `ai.test.js` — emergency short-circuit, blank input rejection, retries on 503, model fallback on 404, thought filtering, safe 502 on non-retryable errors.
- `api-http.test.js` — health, 404 JSON, 401s on protected endpoints (including receipts), AI validation 400, webhook 503 fallback, CORS allow/reject.
- `auth-middleware.test.js` — `requireAuth`, `requireRole`, `requireVerifiedOperator` 401/403 behavior.
- `booking-search.test.js` — appointment code generation, concurrent double-booking prevention, overlap rejection, compound search sort/skip/limit validation.
- `payment-receipt.test.js` — idempotent `toObjectId`, PDFKit PDF generation, receipt access rules.
