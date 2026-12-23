# Service Request and Assignment Backend

Customers create service requests; available service providers accept and complete them. The core guarantee is that a request is assigned to exactly one provider, and a provider holds at most one active request, even under concurrent calls.

**Stack:** Node.js, NestJS 12, TypeScript, PostgreSQL, TypeORM, JWT, Jest + Supertest, Swagger.

## Setup

Prerequisites: Node.js 24.9 or newer (developed on 26) and PostgreSQL 13 or newer.

**1. Install dependencies.**

```bash
npm install
```

**2. Create the environment file** and set `JWT_SECRET` in it. On Windows cmd use `copy` instead of `cp`.

```bash
cp .env.example .env
```

**3. Provide two empty databases**, one for the app and one for the tests. Either start the bundled Postgres, which creates both and matches the URLs already in `.env.example`:

```bash
docker compose up -d
```

or create them on your own Postgres and put their URLs in `.env`:

```sql
CREATE DATABASE service_requests;
CREATE DATABASE service_requests_test;
```

**4. Migrate and seed.** One command creates the schema and inserts the test accounts. It is safe to run again.

```bash
npm run seed
```

There is no separate migration command. Migrations are plain SQL in [src/migrations](src/migrations), and pending ones are applied automatically whenever the app, the seed script, or the tests start. Applied migrations are tracked in the `migrations` table.

**5. Start the server.**

```bash
npm run start:dev    # http://localhost:3000, Swagger UI at /docs
```

| Variable | Purpose |
|---|---|
| `PORT` | HTTP port, defaults to 3000 |
| `DATABASE_URL` | Postgres database used by the app |
| `TEST_DATABASE_URL` | Postgres database used by `npm test`. It is truncated on every run |
| `JWT_SECRET` | Signing key for access tokens |

## Test accounts

Registration is out of scope, so `npm run seed` creates these accounts. All use the password `password123`.

| Email | Role |
|---|---|
| `customer1@example.com`, `customer2@example.com` | Customer |
| `provider1@example.com`, `provider2@example.com`, `provider3@example.com` | Service provider |

Providers start as unavailable.

## Trying the API

Open **http://localhost:3000/docs** for Swagger UI. Call `POST /auth/login`, click **Authorize**, and paste the `accessToken`.

Or with curl (the token extraction uses `jq`):

```bash
# 1. Customer creates a request
CUSTOMER=$(curl -s localhost:3000/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"customer1@example.com","password":"password123"}' | jq -r .accessToken)
curl -s localhost:3000/requests -H "Authorization: Bearer $CUSTOMER" -H 'Content-Type: application/json' \
  -d '{"pickupLat":30.04,"pickupLng":31.23,"destinationLat":30.06,"destinationLng":31.25}'

# 2. Provider becomes available, then accepts and completes it
PROVIDER=$(curl -s localhost:3000/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"provider1@example.com","password":"password123"}' | jq -r .accessToken)
curl -s -X PATCH localhost:3000/providers/me/availability -H "Authorization: Bearer $PROVIDER" \
  -H 'Content-Type: application/json' -d '{"isAvailable":true}'
curl -s localhost:3000/requests -H "Authorization: Bearer $PROVIDER"
curl -s -X POST localhost:3000/requests/<id>/accept   -H "Authorization: Bearer $PROVIDER"
curl -s -X POST localhost:3000/requests/<id>/complete -H "Authorization: Bearer $PROVIDER"
```

## Endpoints

| Method | Endpoint | Who | Result |
|---|---|---|---|
| POST | `/auth/login` | Anyone | `200` with `{ accessToken }` (valid for 1 hour) |
| PATCH | `/providers/me/availability` | Provider | `200`. Body: `{ "isAvailable": true }` |
| POST | `/requests` | Customer | `201` with the new `PENDING` request |
| GET | `/requests` | Both | `200`. Customers get their own requests. Providers get their assigned requests, plus all pending requests while they are available |
| POST | `/requests/:id/accept` | Provider | `200` with the `ACCEPTED` request |
| POST | `/requests/:id/complete` | Assigned provider | `200` with the `COMPLETED` request |
| POST | `/requests/:id/cancel` | Requesting customer | `200` with the `CANCELLED` request |

Errors use one shape everywhere: `{ "statusCode": 409, "message": "...", "error": "Conflict" }`.

| Status | When |
|---|---|
| `400` | Invalid body, unknown field, or an id that is not a UUID |
| `401` | Missing, invalid or expired token; wrong login credentials |
| `403` | Wrong role for the endpoint; an unavailable provider tries to accept |
| `404` | The request does not exist **or belongs to someone else**. The two cases are indistinguishable on purpose, so ids cannot be probed |
| `409` | Invalid status transition; the request was already taken; the provider already has an active request |

## Tests

```bash
npm test
```

The tests in [test/app.e2e-spec.ts](test/app.e2e-spec.ts) boot the whole application and talk to the real database in `TEST_DATABASE_URL` over HTTP. Nothing is mocked. They cover:

- Request creation and acceptance.
- **Simultaneous acceptance:** ten providers accept one request in parallel. Exactly one gets `200`, nine get `409`, the stored row names the winner, and none of the nine losers holds any request afterwards.
- **One active request per provider:** one provider accepts five requests in parallel; exactly one succeeds.
- **Repeated accepts:** a second accept by the same provider returns `200` with a body identical to the first, including `updatedAt`, and still only one assignment exists. The same holds for five parallel retries.
- **Database-level integrity:** raw SQL that bypasses the API cannot give a provider two `ACCEPTED` requests, cannot mark a request `ACCEPTED` or `COMPLETED` without a provider, and cannot attach a provider to a `PENDING` or `CANCELLED` request.
- Unauthorized access: wrong role, another customer's request, another provider's assignment.
- Invalid status transitions.

The concurrency tests were checked against a deliberately broken implementation: with accept rewritten as a read-then-write, all ten providers receive `200` and the suite fails.

## How duplicate assignments are prevented

There are no application-level locks and no read-then-write sequences. Every state change is a single conditional `UPDATE`, backed by constraints that Postgres enforces on its own.

**1. Accept is one atomic statement** ([requests.service.ts](src/requests/requests.service.ts)):

```sql
UPDATE service_requests
SET status = 'ACCEPTED', provider_id = $me, updated_at = now()
WHERE id = $id
  AND status = 'PENDING'
  AND EXISTS (SELECT 1 FROM users u WHERE u.id = $me AND u.is_available);
```

When two providers run this at the same moment, Postgres takes a row lock for the first one. The second waits, and once the first commits, Postgres re-evaluates the `WHERE` clause against the new row version (default `READ COMMITTED` behaviour). The status is no longer `PENDING`, so it updates zero rows and the API returns `409`. Exactly one writer can win.

**2. One active request per provider is a partial unique index:**

```sql
CREATE UNIQUE INDEX one_active_request_per_provider
  ON service_requests (provider_id) WHERE status = 'ACCEPTED';
```

A second accepted row for the same provider is rejected by the database with a unique violation, which the API maps to `409`. This holds for parallel accepts of different requests, where row locks alone would not help because the two statements touch different rows.

**3. A check constraint keeps status and provider consistent:**

```sql
CHECK ((provider_id IS NOT NULL) = (status IN ('ACCEPTED', 'COMPLETED')))
```

**4. Repeated accepts are idempotent.** A retry by the provider who already holds the request matches zero rows, creates nothing, and returns `200` with the existing assignment. This makes client retries after a network failure safe.

Complete and cancel follow the same pattern: the ownership check and the expected current status are part of the `WHERE` clause, so a cancel racing an accept resolves to exactly one winner as well.

I chose this over `SELECT ... FOR UPDATE`, `SERIALIZABLE` transactions, or a Redis lock because it needs no transaction management and no retry logic, has no extra infrastructure to fail, and stays correct with any number of application instances, since the database is the only arbiter.

## Design notes

```
src/
  auth/        login, global AuthGuard (JWT + roles), @Public / @Roles / @CurrentUser
  users/       User entity, provider availability endpoint
  requests/    ServiceRequest entity, controller, service with all lifecycle rules
  migrations/  schema as hand-written SQL
  seed.ts      test accounts
test/          end-to-end tests
```

- **Secure by default.** The auth guard is global, so a new route is protected unless it is explicitly marked `@Public()`. The user id always comes from the verified token, never from the request body or URL.
- **Validation.** A global `ValidationPipe` rejects unknown fields (`forbidNonWhitelisted`), so a client cannot send `status` or `providerId` on create. Coordinates are range-checked.
- **Passwords** are stored as bcrypt hashes, and the hash column is excluded from queries unless it is selected by name.
- **Schema as SQL migrations**, with `synchronize` off, so the constraints that carry the integrity guarantees are explicit and reviewable.
- **Kept small on purpose.** A modular monolith with three modules. No repository wrappers, CQRS, or queues, because nothing in the requirements needs them.

## Assumptions

- An "active" request is one in `ACCEPTED` status.
- A provider may switch to unavailable while holding an active request. They stop seeing and accepting new requests but can still complete the current one.
- A customer may have several pending requests at once.
- A provider trying to complete a request that was never assigned to them gets `404`, including when that request is still pending.
- Pending requests are visible to every available provider, including the customer id. There is no distance filtering.

## Known limitations

- `GET /requests` returns the 100 newest matching requests. There is no pagination or filtering.
- Availability is checked inside the accept statement but the provider row is not locked, so a provider who switches to unavailable in the same instant as accepting may still get the request.
- Access tokens last one hour and cannot be revoked. There are no refresh tokens and no rate limiting on login.
- Migrations run on application start. With several instances they should move to a deploy step.
- The role is read from the token, so a role change would only apply after the next login. Roles never change in this system.
- Optional enhancements: Swagger and a Docker Compose file for the database are included. Redis caching, WebSocket notifications, geolocation-based discovery, and structured logging are not implemented.

## AI tools used

Claude Code (Anthropic) was the only AI tool used. It was used to discuss the architecture, scaffold the project, write the implementation, the tests, and this README, and to run the verification steps described under Tests.
