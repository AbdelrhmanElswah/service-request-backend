# Service Request and Assignment Backend

Customers create service requests; available service providers accept and complete them. The core guarantee is that a request is assigned to exactly one provider, and a provider holds at most one active request, even under concurrent calls. That guarantee is enforced by PostgreSQL, not by application code.

**Stack:** Node.js, NestJS 12, TypeScript, PostgreSQL, TypeORM, JWT, Jest + Supertest, Swagger.

## Setup

Prerequisites:

- Node.js 24.11 or newer. Developed and tested on 26 only; 24.11 is the lowest version the dependencies declare support for.
- PostgreSQL 18, the only version this was run on. Older versions are untested. From the SQL alone, nothing below 13 can work, because the schema calls `gen_random_uuid()` without an extension.
- Docker is optional. It is only a convenient way to get the database.

**1. Install dependencies.**

```bash
npm install
```

**2. Create the environment file.** On Windows cmd use `copy` instead of `cp`.

```bash
cp .env.example .env
```

Then set `JWT_SECRET` in `.env` to a long random value:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**3. Provide two empty databases**, one for the app and one for the tests. Use either option.

Option A, your own PostgreSQL. Create the databases and put your user, password and host into the two URLs in `.env`:

```sql
CREATE DATABASE service_requests;
CREATE DATABASE service_requests_test;
```

Option B, Docker. This starts PostgreSQL 18 with both databases and matches the URLs already in `.env.example`:

```bash
docker compose up -d
```

**4. Migrate and seed.** One command creates the schema and inserts the test accounts. It is safe to run again.

```bash
npm run seed
```

**5. Start the server.**

```bash
npm run start:dev    # http://localhost:3000, Swagger UI at /docs
```

For a compiled build use `npm run build` and then `npm run start:prod`.

## Environment variables

All four are read from `.env`. The app refuses to start if a required one is missing.

| Variable | Required | Purpose |
|---|---|---|
| `PORT` | No, defaults to 3000 | HTTP port |
| `DATABASE_URL` | Yes | PostgreSQL database used by the app and by `npm run seed` |
| `TEST_DATABASE_URL` | For `npm test` | PostgreSQL database used by the tests. **It is truncated on every run**, so it must not be the same database as `DATABASE_URL` |
| `JWT_SECRET` | Yes | Signing key for access tokens |

The tests select `TEST_DATABASE_URL` because Jest sets `NODE_ENV=test`. Nothing else depends on `NODE_ENV`.

The values in `.env.example` are local placeholders that match `docker-compose.yml`. `.env` is ignored by git, and the repository contains no real credentials.

## Database

**Migrations** are hand-written SQL in [src/database/migrations](src/database/migrations). TypeORM's `synchronize` is off, so the constraints that carry the integrity guarantees are explicit and reviewable.

| Migration | What it does |
|---|---|
| `1766448000000-init` | The `users` and `service_requests` tables, the status and role enums, the check constraint and the unique partial index described under [How duplicate assignments are prevented](#how-duplicate-assignments-are-prevented) |
| `1766534400000-pagination-indexes` | Stores `created_at` with millisecond precision and replaces the list indexes with ones that match the paginated queries |
| `1766620800000-updated-at-precision` | Stores `updated_at` with millisecond precision as well, so both timestamps of a request are rounded the same way |

There is no separate migration command. Pending migrations are applied automatically whenever the app, the seed script, or the tests start, and applied ones are tracked in the `migrations` table. Each migration has a `down`; reverting all three and applying them again was verified on a scratch database.

**Seed data.** Registration is out of scope, so `npm run seed` creates these accounts. All use the password `password123`. Running it again changes nothing.

| Email | Role |
|---|---|
| `customer1@example.com`, `customer2@example.com` | Customer |
| `provider1@example.com`, `provider2@example.com`, `provider3@example.com` | Service provider |

Providers start as unavailable.

## API

Interactive documentation is at **http://localhost:3000/docs** (Swagger UI). Call `POST /auth/login`, click **Authorize**, and paste the `accessToken`.

### Authentication and roles

`POST /auth/login` returns a JWT that is valid for one hour. Send it on every other call as `Authorization: Bearer <token>`. Every route requires a token unless it is explicitly public, and login is the only public route.

There are two roles, Customer and Service provider. The user id and the role always come from the verified token, never from the request body or the URL.

### Endpoints

| Method | Endpoint | Who | Result |
|---|---|---|---|
| POST | `/auth/login` | Anyone | `200` with `{ accessToken }` |
| PATCH | `/providers/me/availability` | Provider | `200` with `{ id, isAvailable }`. Body: `{ "isAvailable": true }` |
| POST | `/requests` | Customer | `201` with the new `PENDING` request |
| GET | `/requests` | Both | `200` with one page. Customers get their own requests. Providers get their assigned requests, plus all pending requests while they are available |
| GET | `/requests/:id` | Both | `200` with one request, under the same visibility rules as the list |
| POST | `/requests/:id/accept` | Provider | `200` with the `ACCEPTED` request |
| POST | `/requests/:id/complete` | Assigned provider | `200` with the `COMPLETED` request |
| POST | `/requests/:id/cancel` | Requesting customer | `200` with the `CANCELLED` request |

A request looks like this everywhere it is returned:

```json
{
  "id": "5d1f6a0e-7c0b-4a59-9a3e-0f6f3a0c9b11",
  "customerId": "2af1dedb-df23-4d34-a682-f7dabc7ba54c",
  "providerId": null,
  "pickupLat": 30.04,
  "pickupLng": 31.23,
  "destinationLat": 30.06,
  "destinationLng": 31.25,
  "status": "PENDING",
  "createdAt": "2026-12-23T10:15:30.123Z",
  "updatedAt": "2026-12-23T10:15:30.123Z"
}
```

### Pagination

`GET /requests` is paginated with a cursor, newest first.

| Query parameter | Meaning |
|---|---|
| `limit` | Page size, 1 to 100. Defaults to 20 |
| `cursor` | The `nextCursor` of the previous page. Omit it for the first page |

```json
{ "items": [ ... ], "nextCursor": "MjAyNi0xMi0yM1QxMDoxNTozMC4xMjNafDVkMWY2YTBl...", "hasMore": true }
```

On the last page `hasMore` is `false` and `nextCursor` is `null`. The cursor is opaque to clients. It encodes the `(createdAt, id)` of the last item, so a page costs the same however deep it is, and requests created while a client is paging neither repeat nor shift later pages.

### Errors

Errors use one shape everywhere: `{ "statusCode": 409, "message": "...", "error": "Conflict" }`. For a validation error `message` is a list with one entry per problem.

| Status | When |
|---|---|
| `400` | Invalid body, unknown field, an id that is not a UUID, or an invalid `limit` or `cursor` |
| `401` | Missing, invalid or expired token; wrong login credentials |
| `403` | Wrong role for the endpoint; an unavailable provider tries to accept |
| `404` | The request does not exist **or the caller may not see it**. The two cases are indistinguishable on purpose, so ids cannot be probed |
| `409` | Invalid status transition; the request was already taken; the provider already has an active request |

### Example requests

These run in bash, including Git Bash on Windows. The `json` helper reads one field from a JSON response with Node, so nothing else needs to be installed.

```bash
json() { node -pe "JSON.parse(fs.readFileSync(0)).$1"; }
API=localhost:3000

# Customer logs in and creates a request
CUSTOMER=$(curl -s $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"customer1@example.com","password":"password123"}' | json accessToken)
REQUEST_ID=$(curl -s $API/requests -H "Authorization: Bearer $CUSTOMER" -H 'Content-Type: application/json' \
  -d '{"pickupLat":30.04,"pickupLng":31.23,"destinationLat":30.06,"destinationLng":31.25}' | json id)

# Provider logs in, becomes available, and sees the pending request
PROVIDER=$(curl -s $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"provider1@example.com","password":"password123"}' | json accessToken)
curl -s -X PATCH $API/providers/me/availability -H "Authorization: Bearer $PROVIDER" \
  -H 'Content-Type: application/json' -d '{"isAvailable":true}'
curl -s "$API/requests?limit=10" -H "Authorization: Bearer $PROVIDER"

# Provider accepts and completes it
curl -s -X POST $API/requests/$REQUEST_ID/accept   -H "Authorization: Bearer $PROVIDER"
curl -s -X POST $API/requests/$REQUEST_ID/complete -H "Authorization: Bearer $PROVIDER"

# The customer sees the final state
curl -s $API/requests/$REQUEST_ID -H "Authorization: Bearer $CUSTOMER"
```

A second provider who tries to accept the same request gets `409 Request is no longer available`. Cancelling it now also gets `409`, because only a pending request can be cancelled.

## Tests

```bash
npm test
```

The end-to-end and integration tests boot the application against the real PostgreSQL database in `TEST_DATABASE_URL`. The database is never mocked.

| Tests | What they show |
|---|---|
| [test/app.e2e-spec.ts](test/app.e2e-spec.ts) | The five scenarios the assessment asks for, over HTTP: creation and acceptance, simultaneous acceptance, one active request per provider, unauthorized access, invalid status transitions. Also repeated accepts and the database constraints |
| [test/accept-race.e2e-spec.ts](test/accept-race.e2e-spec.ts) | The same races with the interleaving forced instead of left to timing |
| [test/integration](test/integration) | The repositories against PostgreSQL: the atomic statements, the constraints, the indexes and the query plans of the paginated lists |
| [test/pagination.e2e-spec.ts](test/pagination.e2e-spec.ts), [test/request-by-id.e2e-spec.ts](test/request-by-id.e2e-spec.ts), [test/auth-availability.e2e-spec.ts](test/auth-availability.e2e-spec.ts) | Paging, visibility of single requests, login, tokens and availability |
| [test/architecture/layers.spec.ts](test/architecture/layers.spec.ts) | The dependency rules described under [Architecture](#architecture) |
| `src/**/*.spec.ts` | Unit tests of the domain rules, the cursor encoding and the auth adapters, without a database |

What the concurrency tests check:

- **Simultaneous acceptance:** ten providers accept one request in parallel. Exactly one gets `200`, nine get `409`, the stored row names the winner, and none of the nine losers holds any request afterwards.
- **One active request per provider:** one provider accepts five requests in parallel; exactly one succeeds.
- **Repeated accepts:** a second accept by the same provider returns `200` with a body identical to the first, including `updatedAt`, and still only one assignment exists. The same holds for five parallel retries.
- **Database-level integrity:** raw SQL that bypasses the API cannot give a provider two `ACCEPTED` requests, cannot mark a request `ACCEPTED` or `COMPLETED` without a provider, and cannot attach a provider to a `PENDING` or `CANCELLED` request.

**Do the tests detect a broken implementation?** To find out, accept was temporarily rewritten as a read-then-write. The parallel tests alone did not fail reliably: ten HTTP calls on one machine rarely overlap inside the few milliseconds that matter. That is why the forced-interleaving tests exist. They hold a row lock on the request in a second connection, wait until the accept under test is blocked on it according to `pg_stat_activity`, and only then let the first transaction commit. Against the read-then-write version these tests fail every time.

## How duplicate assignments are prevented

There are no application-level locks and no read-then-write sequences. Every state change is a single conditional `UPDATE`, backed by constraints that PostgreSQL enforces on its own.

**1. Accept is one atomic statement** ([typeorm-request.repository.ts](src/requests/infrastructure/typeorm-request.repository.ts)):

```sql
UPDATE service_requests
SET status = 'ACCEPTED', provider_id = $me, updated_at = now()
WHERE id = $id
  AND status = 'PENDING'
  AND EXISTS (SELECT 1 FROM users u WHERE u.id = $me AND u.is_available);
```

When two providers run this at the same moment, PostgreSQL takes a row lock for the first one. The second waits, and once the first commits, PostgreSQL re-evaluates the `WHERE` clause against the new row version (default `READ COMMITTED` behaviour). The status is no longer `PENDING`, so it updates zero rows and the API returns `409`. Exactly one writer can win.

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

After the statement, the handler reads the row once to tell the caller what happened: accepted, taken by someone else, or not available to them. That read only explains the outcome. It decides nothing.

Complete and cancel follow the same pattern: the ownership check and the expected current status are part of the `WHERE` clause, so a cancel racing an accept resolves to exactly one winner as well.

This was chosen over `SELECT ... FOR UPDATE`, `SERIALIZABLE` transactions, or a Redis lock because it needs no transaction management and no retry logic, has no extra infrastructure to fail, and stays correct with any number of application instances, since the database is the only arbiter.

## Architecture

A modular monolith: one deployable, one database, split into modules with explicit boundaries.

| Module | Responsibility | Depends on |
|---|---|---|
| [auth](src/auth) | Login, issuing and verifying tokens, the global guard that authenticates every route and checks roles | `users` |
| [users](src/users) | User accounts and provider availability | |
| [requests](src/requests) | The service request and its whole lifecycle: create, list, accept, complete, cancel | `users` |
| [shared](src/shared) | The few things every module needs: the authenticated actor and roles, coordinates, the error categories and their mapping to HTTP, pagination | |
| [database](src/database) | The connection, the migrations and the seed script | everything, it wires the app |

Inside a module the code is layered, and dependencies point inwards:

```
presentation    controllers, request DTOs, the guard
      |
application     one handler per use case, and the ports they need
      |
domain          the ServiceRequest, its rules and errors, the repository contract
      ^
infrastructure  TypeORM repositories, bcrypt, JWT
```

A layer exists only where it has content. `users` and `auth` have no domain layer because they have no business rules beyond what the handlers do.

**Use cases.** Each one is a command or a query with its own handler, dispatched through the `@nestjs/cqrs` buses: `Login`, `UpdateProviderAvailability`, `CreateRequest`, `AcceptRequest`, `CompleteRequest`, `CancelRequest`, `GetRequestById`, `GetCustomerRequests`, `GetProviderRequests`. Controllers only translate HTTP into a command or a query. This is the lightweight form of CQRS: one database, no events, no sagas, no separate read store. Writes go through `RequestRepository`; the paginated lists go through `RequestReadRepository`, which returns the API shape directly.

**Boundaries between modules.** A module is used only through its `index.ts`. `users` exposes two narrow readers there: one gives `auth` the credentials for a login, the other tells `requests` whether a provider is available. Neither module can reach the user table's ORM model.

There is one intentional exception. The accept statement reads `users.is_available` in SQL, from inside the `requests` module. Asking `users` first and writing afterwards would reopen the gap the statement exists to close, so the read stays part of the one statement. The exception is documented at the statement and listed in the architecture test, which fails if another one appears.

**Rules that are tested, not just written down.** [test/architecture/layers.spec.ts](test/architecture/layers.spec.ts) reads every import under `src/` and fails when the domain imports a framework, a layer imports outwards, a module depends on one it is not allowed to, or an import bypasses another module's `index.ts`.

**Other decisions:**

- **Secure by default.** The auth guard is global, so a new route is protected unless it is explicitly marked `@Public()`.
- **Validation.** A global `ValidationPipe` rejects unknown fields, so a client cannot send `status` or `providerId` on create. Values are not coerced: `"30.04"` is not accepted as a number. Coordinates are range-checked.
- **Errors.** Business failures are plain domain errors in four categories (not found, conflict, forbidden, unauthorized). One exception filter maps them to HTTP, which is what keeps the error shape consistent.
- **Passwords** are stored as bcrypt hashes, and the hash column is excluded from queries unless it is selected by name.

**The trade-off.** The first version of this project was three modules with one service each, and for seven endpoints that was enough. The layered version costs more files. What it buys is that the lifecycle rules are unit-tested without a database, the domain has no framework in it, and the boundaries are checked on every test run instead of relying on discipline. It was deliberately kept from growing further: there is no generic repository, no base handler, no event system, and no layer without content.

## Requirement coverage

| Assessment section | Where |
|---|---|
| 3.1 Two roles, seeded accounts | [seed.ts](src/database/seed.ts), `user_role` enum in the first migration |
| 3.2 Provider availability | `PATCH /providers/me/availability`; availability is checked inside the accept statement |
| 3.3 Request creation | `POST /requests`; all listed fields are columns of `service_requests` |
| 3.4 Assignment, including simultaneous and repeated accepts | [How duplicate assignments are prevented](#how-duplicate-assignments-are-prevented) |
| 3.5 Lifecycle and ownership | [service-request.ts](src/requests/domain/service-request.ts) and the conditional updates in the repository |
| 3.6 Security and validation | Global guard, roles, `ValidationPipe`, one error shape, `404` for other users' requests |
| 4 Endpoints | All seven, plus `GET /requests/:id` |
| 5 Tests | [Tests](#tests) |
| 6 Optional enhancements | Swagger and a Docker Compose file for the database. Redis caching, WebSocket notifications, geolocation-based discovery and structured logging are not implemented |

## Assumptions

- An "active" request is one in `ACCEPTED` status.
- A provider may switch to unavailable while holding an active request. They stop seeing and accepting new requests but can still complete the current one.
- A customer may have several pending requests at once.
- A provider trying to complete a request that was never assigned to them gets `404`, including when that request is still pending.
- Pending requests are visible to every available provider, including the customer id. There is no distance filtering.
- Once accepted, a request can only be completed. Neither side can cancel it, because the assessment only allows cancelling a pending request.

## Known limitations

- Availability is checked inside the accept statement but the provider row is not locked, so a provider who switches to unavailable in the same instant as accepting may still get the request.
- Access tokens last one hour and cannot be revoked. There are no refresh tokens and no rate limiting on login.
- The role is read from the token, so a role change would only apply after the next login. Roles never change in this system.
- Migrations run on application start. With several instances they should move to a deploy step.
- `GET /requests` has no filters, for example by status, and returns no total count.
- For an available provider the list combines "assigned to me" and "all pending" in one query. That is fine at this size; at scale it should become two indexed queries merged with `UNION ALL`.
- The Docker Compose file starts only the database, not the app. The project was developed against a local PostgreSQL 18 on a machine without Docker, so the Compose file has not been run. The local-database setup above is the verified path.

## AI-assisted development

One AI tool was used, Claude Code (Anthropic), and it did most of the hands-on work. This section separates what it did from what I did.

**What Claude Code did**

- Proposed the design: the database-level approach to duplicate assignment with the alternatives it is compared to above, and the module and layer structure.
- Wrote the application code, the migrations, the tests and this README.
- Ran the verification: the test suite after every step, the concurrency tests against a deliberately broken accept, the query plans, the migration rollbacks, and the setup in this README starting from empty databases.

**What I did**

- Set the requirements and the constraints for each step. For example: the atomic accept and transition statements must not change during the restructuring, existing tests and database constraints must not be weakened, and nothing speculative such as generic repositories or an event system may be added.
- Chose between the options it presented: one handler per use case, availability exposed through the `users` public API instead of a second SQL reader inside `requests`, and geolocation left out of scope.
- Reviewed its report of the changes and the test results after each phase, and either approved the phase or asked for corrections before the next one started. The matching precision of the two timestamps and the uniform `401` and `403` bodies are corrections I asked for at that stage.
