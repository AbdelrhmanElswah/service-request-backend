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

All are read from `.env`. The app refuses to start if a required one is missing.

| Variable | Required | Purpose |
|---|---|---|
| `PORT` | No, defaults to 3000 | HTTP port |
| `DATABASE_URL` | Yes | PostgreSQL database used by the app and by `npm run seed` |
| `TEST_DATABASE_URL` | For `npm test` | PostgreSQL database used by the tests. **It is truncated on every run**, so it must not be the same database as `DATABASE_URL` |
| `JWT_SECRET` | Yes | Signing key for access tokens |
| `DB_LOCK_TIMEOUT_MS` | No, defaults to 5000 | Longest wait for a row lock, in milliseconds. A call that would wait longer is answered with `503` |

The tests select `TEST_DATABASE_URL` because Jest sets `NODE_ENV=test`. Nothing else depends on `NODE_ENV`.

The values in `.env.example` are local placeholders that match `docker-compose.yml`. `.env` is ignored by git, and the repository contains no real credentials.

## Database

**Migrations** are hand-written SQL in [src/database/migrations](src/database/migrations). TypeORM's `synchronize` is off, so the constraints that carry the integrity guarantees are explicit and reviewable.

| Migration | What it does |
|---|---|
| `1766448000000-init` | The `users` and `service_requests` tables, the status and role enums, the check constraint and the unique partial index described under [How duplicate assignments are prevented](#how-duplicate-assignments-are-prevented) |
| `1766534400000-pagination-indexes` | Stores `created_at` with millisecond precision and replaces the list indexes with ones that match the paginated queries |
| `1766620800000-updated-at-precision` | Stores `updated_at` with millisecond precision as well, so both timestamps of a request are rounded the same way |
| `1766707200000-provider-is-not-customer` | Adds a check constraint: a request cannot be assigned to the user who created it |

There is no separate migration command. Pending migrations are applied automatically whenever the app, the seed script, or the tests start, and applied ones are tracked in the `migrations` table. Each migration has a `down`, and each was reverted and applied again on a scratch database. The last one refuses to apply, changing nothing, if a row that breaks its rule already exists.

**Seed data.** Registration is out of scope, so `npm run seed` creates these accounts. All use the password `password123`. Running it again changes nothing.

| Email | Role |
|---|---|
| `customer1@example.com`, `customer2@example.com` | Customer |
| `provider1@example.com`, `provider2@example.com`, `provider3@example.com` | Service provider |

Providers start as unavailable.

## API

Interactive documentation is at **http://localhost:3000/docs** (Swagger UI). Call `POST /auth/login`, click **Authorize**, and paste the `accessToken`.

### Authentication and roles

`POST /auth/login` returns a JWT that is valid for one hour. Send it on every other call as `Authorization: Bearer <token>`. Every API route requires a token unless it is explicitly public, and login is the only public one. The Swagger UI at `/docs` is open as well.

There are two roles, Customer and Service provider. The user id and the role always come from the verified token, never from the request body or the URL. The role in a token is treated as a claim: on every request the guard reads the role stored for that user and answers `401` if the account no longer exists or its role is not the one the token claims.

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

Errors use one shape: `{ "statusCode": 409, "message": "...", "error": "Conflict" }`. For a validation error `message` is a list with one entry per problem.

| Status | When |
|---|---|
| `400` | Invalid body, unknown field, an id that is not a UUID, or an invalid `limit` or `cursor` |
| `401` | Missing, invalid or expired token, or one whose claims are not a user id, a known role and an expiry; a token whose user no longer exists or holds a different role; wrong login credentials |
| `403` | Wrong role for the endpoint; an unavailable provider tries to accept; accepting one's own request |
| `404` | The request does not exist **or the caller may not see it**. The two cases are indistinguishable on purpose, so ids cannot be probed |
| `409` | Invalid status transition; the request was already taken; the provider already has an active request |
| `413`, `415` | A body over 100 kB, or in an encoding the server does not read |
| `500` | An unexpected failure. The body is always the same and says nothing about the cause, which is logged on the server |
| `503` | The call waited for a row lock longer than `DB_LOCK_TIMEOUT_MS`. Nothing was changed and the call can be repeated |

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
| [test/accept-availability-race.e2e-spec.ts](test/accept-availability-race.e2e-spec.ts) | Accepting a request while the same provider changes availability, in both orders |
| [test/multi-instance.e2e-spec.ts](test/multi-instance.e2e-spec.ts) | The same guarantees with two instances of the application on one database |
| [test/lifecycle.e2e-spec.ts](test/lifecycle.e2e-spec.ts) | Every action against every status, by the party it belongs to and by an outsider; what a provider is offered |
| [test/error-handling.e2e-spec.ts](test/error-handling.e2e-spec.ts) | Lock waits that exceed the limit, and unexpected errors |
| [test/integration](test/integration) | The repositories against PostgreSQL: the conditional writes, the constraints, the indexes and the query plans of the paginated lists |
| [test/pagination.e2e-spec.ts](test/pagination.e2e-spec.ts), [test/request-by-id.e2e-spec.ts](test/request-by-id.e2e-spec.ts), [test/auth-availability.e2e-spec.ts](test/auth-availability.e2e-spec.ts) | Paging, visibility of single requests, login, tokens and availability |
| [test/architecture/layers.spec.ts](test/architecture/layers.spec.ts) | The dependency rules described under [Architecture](#architecture) |
| `src/**/*.spec.ts` | Unit tests of the domain rules, the cursor encoding, the auth adapters and the auth guard, without a database |

What the concurrency tests check:

- **Simultaneous acceptance:** ten providers accept one request in parallel. Exactly one gets `200`, nine get `409`, the stored row names the winner, and none of the nine losers holds any request afterwards.
- **One active request per provider:** one provider accepts five requests in parallel; exactly one succeeds.
- **Repeated accepts:** a second accept by the same provider returns `200` with a body identical to the first, including `updatedAt`, and still only one assignment exists. The same holds for five parallel retries.
- **Database-level integrity:** raw SQL that bypasses the API cannot give a provider two `ACCEPTED` requests, cannot mark a request `ACCEPTED` or `COMPLETED` without a provider, and cannot attach a provider to a `PENDING` or `CANCELLED` request.
- **Accepting while availability changes:** both orders are forced with real row locks on separate connections. An accept waits for an availability change that is in flight and is rejected with `403` once it commits. An availability change waits for an accept that is in flight and is applied after it. Two accepts by one provider run one after the other. A different provider is not held up. A failed accept leaves nothing behind and releases its lock, and no accept leaves a transaction open, whatever its outcome.

**Do the tests detect a broken implementation?** To find out, accept was temporarily rewritten as a read-then-write. The parallel tests alone did not fail reliably: ten HTTP calls on one machine rarely overlap inside the few milliseconds that matter. That is why the forced-interleaving tests exist. They hold a row lock in a second connection, wait until the statement under test is blocked on it according to `pg_stat_activity`, and only then let the first transaction end. Against the read-then-write version these tests fail every time. The same was done for the provider lock: without it, four of the availability tests fail.

The tests added after the first version were checked the same way. One rule at a time was broken on purpose in a scratch copy: no lock timeout, no `503` mapping, the status or the owner left out of the cancel and complete statements, the last migration not applied, token claims not validated, a transaction left open after a failed or a successful accept, and others. Each of these made at least one test fail.

## How duplicate assignments are prevented

There are no application-level locks and no read-then-write sequences in application code. Every state change is a conditional `UPDATE`, backed by row locks and constraints that PostgreSQL enforces on its own.

**1. Accept is one short transaction of two statements** ([typeorm-request.repository.ts](src/requests/infrastructure/typeorm-request.repository.ts)):

```sql
BEGIN;  -- READ COMMITTED
SELECT 1 FROM users WHERE id = $me FOR UPDATE;   -- lock the provider

UPDATE service_requests
SET status = 'ACCEPTED', provider_id = $me, updated_at = now()
WHERE id = $id
  AND status = 'PENDING'
  AND EXISTS (SELECT 1 FROM users u WHERE u.id = $me AND u.is_available);
COMMIT;
```

**Two providers, one request.** When two providers run this at the same moment, PostgreSQL takes a row lock on the request for the first `UPDATE`. The second waits, and once the first commits, PostgreSQL re-evaluates the `WHERE` clause against the new row version (`READ COMMITTED` behaviour). The status is no longer `PENDING`, so it updates zero rows and the API returns `409`. Exactly one writer can win.

**One provider, accepting while changing availability.** The first statement locks the provider's own row. Changing availability is an `UPDATE` of that same row, so the two operations can only run one after the other:

- If the availability change commits first, the accept sees the new value and is rejected with `403`.
- If the accept takes the lock first, the availability change waits until the accept has committed and is applied after it.

The `UPDATE` alone is not enough for this. It only reads the provider's row, so it takes no lock on it and checks availability against the snapshot taken when the statement started. An accept that was waiting for the request row could then succeed after the provider's switch to unavailable had already been committed and confirmed.

A provider locks only their own row, so different providers never wait for each other here. Locks are always taken in the same order, provider and then request, and no other operation holds two locks at once, so this cannot deadlock.

**Waiting is bounded.** Every database connection runs with PostgreSQL's `lock_timeout` (`DB_LOCK_TIMEOUT_MS`, 5 seconds by default). A statement that would wait longer for a row lock fails, its transaction is rolled back, and the API answers `503` so the client can retry. Without the limit a stuck transaction would hold its waiters, and their connections, for as long as it lived.

**More than one instance.** None of this lives in application memory, so it does not depend on how many instances run. The tests start two instances on one database and send the competing calls to different ones.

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

After the transaction, the handler reads the row once to tell the caller what happened: accepted, taken by someone else, or not available to them. That read only explains the outcome. It decides nothing.

Complete and cancel are single statements of the same kind: the ownership check and the expected current status are part of the `WHERE` clause, so a cancel racing an accept resolves to exactly one winner as well. Changing availability is also a single `UPDATE`. It needs no explicit lock of its own, because an `UPDATE` takes the row lock that the accept's `FOR UPDATE` conflicts with.

**Alternatives.** `SERIALIZABLE` transactions would need retry logic for serialization failures, and a Redis lock would add infrastructure that can fail and a second source of truth. Row locks and constraints need neither, and they stay correct with any number of application instances, since the database is the only arbiter. `SELECT ... FOR UPDATE` is used in exactly one place, the provider row, because that is the one row an accept depends on without writing to it. The request row needs no explicit lock: the conditional `UPDATE` takes it.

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

**Boundaries between modules.** A module is used only through its `index.ts`. `users` exposes three narrow readers there: one gives `auth` the credentials for a login, one gives it the role an account holds now, and one tells `requests` whether a provider is available. Neither module can reach the user table's ORM model.

There is one intentional exception. The accept transaction locks the provider's row in `users` and reads `users.is_available` in SQL, from inside the `requests` module. Asking `users` first and writing afterwards would reopen the gap the transaction exists to close, so the lock, the check and the write share one transaction on one connection. The exception is documented at the statements and listed in the architecture test, which fails if another one appears.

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
- A request cannot be accepted by the user who created it. The API cannot produce that situation, since an account has exactly one role, but nothing in the original schema ruled it out for data written some other way. A check constraint now does, and the API answers `403`.

## Known limitations

- A call that hits the lock timeout is answered with `503` and is not retried by the server. The client decides whether to repeat it.
- The two-instance tests run both instances in one process. They share nothing but the database, which is what the guarantees rest on, but separate machines behind a real load balancer were not tested.
- Only the accept is serialized with availability changes. The list of pending requests reads availability without a lock, so a provider who has just switched to unavailable can still receive one page that was already being built. Accepting from that page is rejected.
- Access tokens last one hour and cannot be revoked one by one. A token does stop working as soon as its account is removed or holds a different role, because the guard checks the stored account on every request. An account removed in the instant between that check and a write is still refused by the foreign key, but as a `500`. There are no refresh tokens and no rate limiting on login.
- Login compares the email exactly as stored, including letter case.
- The database does not check that `customer_id` belongs to a customer account and `provider_id` to a provider account. The API does, from the role stored for the user, which the guard confirms on every request.
- Confirming the role costs one extra query on every authenticated request: a primary-key read of `users`, measured at roughly 1 ms on the development machine on a request of 4 to 5 ms. It is not cached, so a removed account is refused at once; a short-lived cache would trade that for fewer reads. For a provider, listing or reading requests then reads the same row a second time for availability. The two reads are kept apart because they serve different modules (`auth` and `requests`) and availability has to be read when the list is built.
- Migrations run on application start. With several instances they should move to a deploy step.
- `GET /requests` has no filters, for example by status, and returns no total count.
- For an available provider the list combines "assigned to me" and "all pending" in one query. That is fine at this size; at scale it should become two indexed queries merged with `UNION ALL`.
- `npm audit` reports moderate advisories for `glob` and `minimatch`, which Jest depends on. They are development dependencies only: `npm audit --omit=dev` reports none. The only fix npm offers is a forced change of the Jest version, which was not applied.
- The Docker Compose file starts only the database, not the app. The project was developed against a local PostgreSQL 18 on a machine without Docker, so the Compose file has not been run. The local-database setup above is the verified path.

## AI-assisted development

One AI tool was used, Claude Code (Anthropic), and it did most of the hands-on work. This section separates what it did from what I did.

**What Claude Code did**

- Proposed the design: the database-level approach to duplicate assignment with the alternatives it is compared to above, and the module and layer structure.
- Wrote the application code, the migrations, the tests and this README.
- Ran the verification: the test suite after every step, the concurrency tests against a deliberately broken accept, the query plans, the migration rollbacks, and the setup in this README starting from empty databases.
- After the first version: implemented the provider row lock, audited the code and fixed what the audit found (unbounded lock waits, unexpected errors leaking through as raw `500`s, the missing own-request constraint, login timing, unvalidated token claims), implemented the check of a token's role against the stored account and measured its cost, and checked the new tests against deliberately broken code.

**What I did**

- Set the requirements and the constraints for each step. For example: the atomic accept and transition statements must not change during the restructuring, existing tests and database constraints must not be weakened, and nothing speculative such as generic repositories or an event system may be added.
- Chose between the options it presented: one handler per use case, availability exposed through the `users` public API instead of a second SQL reader inside `requests`, and geolocation left out of scope.
- Reviewed its report of the changes and the test results after each phase, and either approved the phase or asked for corrections before the next one started. The matching precision of the two timestamps and the uniform `401` and `403` bodies are corrections I asked for at that stage.
- Specified the work that followed the first version: that accepting a request and changing availability must lock the same provider row and be tested with forced interleavings on separate connections, what the audit had to cover, and what the final verification had to check. I approved each round from its report before the next one.
- Decided that the role in a token must be confirmed against the stored account on every request, and specified the cases to reject with `401`: a deleted user, a role that differs from the stored one, and an unsupported stored role.
