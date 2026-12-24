import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ServiceRequestOrmEntity } from '../src/requests/infrastructure/service-request.orm-entity';
import { UserOrmEntity } from '../src/users/infrastructure/user.orm-entity';
import { bearer, bootTestApp, TestApp } from './support/app';
import { holdOpenTransaction, waitUntilWaiting } from './support/in-flight-accept';

/**
 * Accepting a request and changing the provider's availability at the same time.
 *
 * Both operations lock the provider's row in `users`, so they run one after the other and the
 * result is always that of one of the two possible orders. Each test forces an interleaving
 * with real row locks on independent connections: a transaction is held open, the test waits
 * until PostgreSQL reports the other statement as waiting for it, and only then lets go.
 */
describe('accepting a request while the provider changes availability', () => {
  let t: TestApp;
  let customer: string;
  const coords = { pickupLat: 30.04, pickupLng: 31.23, destinationLat: 30.06, destinationLng: 31.25 };
  const held: { rollback: () => Promise<void> }[] = [];

  // The statements PostgreSQL shows for each step while it waits for a lock.
  const LOCKING_THE_PROVIDER = 'SELECT%FROM users%FOR UPDATE%';
  const ASSIGNING_THE_REQUEST = 'UPDATE "service_requests"%';
  const CHANGING_AVAILABILITY = 'UPDATE "users"%';

  const newRequestId = async (): Promise<string> =>
    (await t.api().post('/requests').set(bearer(customer)).send(coords).expect(201)).body.id;
  // .then() makes supertest send the request now instead of when it is awaited.
  const startAccept = (id: string, token: string) =>
    t.api().post(`/requests/${id}/accept`).set(bearer(token)).then((res) => res);
  const startAvailability = (token: string, isAvailable: boolean) =>
    t.api().patch('/providers/me/availability').set(bearer(token)).send({ isAvailable }).then((res) => res);
  const hold = async (sql: string, params: unknown[]) => {
    const transaction = await holdOpenTransaction(t.db, sql, params);
    held.push(transaction);
    return transaction;
  };
  /** Holds the row lock on a request without changing it, so an accept stops right before its write. */
  const holdRequest = (id: string) => hold('SELECT 1 FROM service_requests WHERE id = $1 FOR UPDATE', [id]);

  const storedRequest = async (id: string) => {
    const { status, providerId } = await t.db.getRepository(ServiceRequestOrmEntity).findOneByOrFail({ id });
    return { status, providerId };
  };
  const isAvailable = async (id: string) => (await t.db.getRepository(UserOrmEntity).findOneByOrFail({ id })).isAvailable;
  const activeRequests = (providerId: string) =>
    t.db.getRepository(ServiceRequestOrmEntity).countBy({ providerId, status: 'ACCEPTED' as never });
  const unavailable = { statusCode: 403, message: 'Set yourself as available before accepting requests', error: 'Forbidden' };

  beforeAll(async () => {
    t = await bootTestApp();
    customer = await t.tokenFor('customer1@example.com');
  });
  // A failed assertion must not leave a lock behind for the next test.
  afterEach(async () => {
    for (const transaction of held.splice(0)) await transaction.rollback();
  });
  afterAll(() => t.app.close());

  it('rejects an accept once the provider has become unavailable', async () => {
    const [id, provider] = [await newRequestId(), await t.newProvider()];

    expect((await startAvailability(provider.token, false)).status).toBe(200);
    const res = await startAccept(id, provider.token);

    expect({ status: res.status, body: res.body }).toEqual({ status: 403, body: unavailable });
    expect(await storedRequest(id)).toEqual({ status: 'PENDING', providerId: null });
    expect(await isAvailable(provider.id)).toBe(false);
  });

  it('makes an accept wait for an availability change that is in flight, and rejects it when that change commits', async () => {
    const [id, provider] = [await newRequestId(), await t.newProvider()];
    const change = await hold('UPDATE users SET is_available = false WHERE id = $1', [provider.id]);

    const accept = startAccept(id, provider.token);
    const waiting = await waitUntilWaiting(t.db, LOCKING_THE_PROVIDER);
    expect(waiting.blockedBy).toEqual([change.pid]);
    expect(await storedRequest(id)).toEqual({ status: 'PENDING', providerId: null });
    await change.commit();
    const res = await accept;

    expect({ status: res.status, body: res.body }).toEqual({ status: 403, body: unavailable });
    expect(await storedRequest(id)).toEqual({ status: 'PENDING', providerId: null });
    expect(await isAvailable(provider.id)).toBe(false);
    expect(await activeRequests(provider.id)).toBe(0);
  });

  it('lets the waiting accept through when the in-flight availability change is rolled back', async () => {
    const [id, provider] = [await newRequestId(), await t.newProvider()];
    const change = await hold('UPDATE users SET is_available = false WHERE id = $1', [provider.id]);

    const accept = startAccept(id, provider.token);
    await waitUntilWaiting(t.db, LOCKING_THE_PROVIDER);
    await change.rollback();
    const res = await accept;

    expect(res.status).toBe(200);
    expect(await storedRequest(id)).toEqual({ status: 'ACCEPTED', providerId: provider.id });
    expect(await isAvailable(provider.id)).toBe(true);
  });

  it('makes an availability change wait for an accept that is in flight, and applies it after the accept', async () => {
    const [id, provider] = [await newRequestId(), await t.newProvider()];
    const request = await holdRequest(id);

    // The accept has locked the provider and now waits for the request row.
    const accept = startAccept(id, provider.token);
    const acceptWaiting = await waitUntilWaiting(t.db, ASSIGNING_THE_REQUEST);
    const change = startAvailability(provider.token, false);
    const changeWaiting = await waitUntilWaiting(t.db, CHANGING_AVAILABILITY);

    expect(changeWaiting.blockedBy).toEqual([acceptWaiting.pid]);
    expect(await isAvailable(provider.id)).toBe(true);
    await request.rollback();
    const [accepted, changed] = await Promise.all([accept, change]);

    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ id, status: 'ACCEPTED', providerId: provider.id });
    expect({ status: changed.status, body: changed.body }).toEqual({ status: 200, body: { id: provider.id, isAvailable: false } });
    expect(await storedRequest(id)).toEqual({ status: 'ACCEPTED', providerId: provider.id });
    expect(await isAvailable(provider.id)).toBe(false);
  });

  it('runs two accepts by the same provider one after the other, and only the first gets a request', async () => {
    const [first, second, provider] = [await newRequestId(), await newRequestId(), await t.newProvider()];
    const request = await holdRequest(first);

    const firstAccept = startAccept(first, provider.token);
    const firstWaiting = await waitUntilWaiting(t.db, ASSIGNING_THE_REQUEST);
    const secondAccept = startAccept(second, provider.token);
    const secondWaiting = await waitUntilWaiting(t.db, LOCKING_THE_PROVIDER);

    expect(secondWaiting.blockedBy).toEqual([firstWaiting.pid]);
    await request.rollback();
    const [won, lost] = await Promise.all([firstAccept, secondAccept]);

    expect(won.status).toBe(200);
    expect({ status: lost.status, body: lost.body }).toEqual({
      status: 409,
      body: { statusCode: 409, message: 'You already have an active request', error: 'Conflict' },
    });
    expect(await storedRequest(first)).toEqual({ status: 'ACCEPTED', providerId: provider.id });
    expect(await storedRequest(second)).toEqual({ status: 'PENDING', providerId: null });
    expect(await activeRequests(provider.id)).toBe(1);
  });

  it('does not make another provider wait', async () => {
    const [blockedId, freeId] = [await newRequestId(), await newRequestId()];
    const [blocked, free] = [await t.newProvider(), await t.newProvider()];
    const request = await holdRequest(blockedId);
    const blockedAccept = startAccept(blockedId, blocked.token);
    const waiting = await waitUntilWaiting(t.db, ASSIGNING_THE_REQUEST);

    // Everything the other provider does completes while the first accept still holds its lock.
    expect((await startAvailability(free.token, false)).status).toBe(200);
    expect((await startAvailability(free.token, true)).status).toBe(200);
    expect((await startAccept(freeId, free.token)).status).toBe(200);
    expect(await waitUntilWaiting(t.db, ASSIGNING_THE_REQUEST)).toEqual(waiting);
    expect(await storedRequest(freeId)).toEqual({ status: 'ACCEPTED', providerId: free.id });
    expect(await storedRequest(blockedId)).toEqual({ status: 'PENDING', providerId: null });

    await request.rollback();
    expect((await blockedAccept).status).toBe(200);
    expect(await storedRequest(blockedId)).toEqual({ status: 'ACCEPTED', providerId: blocked.id });
  });

  // A transaction left open would keep its locks, and its pooled connection, for good.
  it('leaves no transaction open after an accept, whatever its outcome', async () => {
    const [provider, rival, away] = [await t.newProvider(), await t.newProvider(), await t.newProvider(false)];
    const [first, second] = [await newRequestId(), await newRequestId()];
    // Watched from a connection outside the application's pool: a pooled one could be the very
    // connection that was handed back with its transaction still open.
    const url = t.app.get(ConfigService).getOrThrow<string>('TEST_DATABASE_URL');
    const observer = await new DataSource({ type: 'postgres', url }).initialize();
    const openTransactions = async (): Promise<number> =>
      (
        await observer.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND backend_type = 'client backend'
             AND pid <> pg_backend_pid() AND state IS DISTINCT FROM 'idle'`,
        )
      )[0].n;

    const outcomes: [string, string, string, number][] = [
      ['accepted', first, provider.token, 200],
      ['accepted again by the same provider', first, provider.token, 200],
      ['already taken by another provider', first, rival.token, 409],
      ['refused by the unique index', second, provider.token, 409],
      ['refused because the provider is unavailable', second, away.token, 403],
      ['unknown request', randomUUID(), rival.token, 404],
    ];
    try {
      for (const [outcome, id, token, status] of outcomes) {
        const res = await startAccept(id, token);
        expect({ outcome, status: res.status, open: await openTransactions() }).toEqual({ outcome, status, open: 0 });
      }
    } finally {
      await observer.destroy();
    }
    // NOWAIT fails at once if any of these accepts still held its provider's row.
    for (const { id } of [provider, rival, away]) {
      await (await hold('SELECT 1 FROM users WHERE id = $1 FOR UPDATE NOWAIT', [id])).rollback();
    }
  });

  it('rolls a failed accept back completely and releases the provider lock', async () => {
    const [first, second, provider] = [await newRequestId(), await newRequestId(), await t.newProvider()];
    expect((await startAccept(first, provider.token)).status).toBe(200);
    const before = await t.db.getRepository(ServiceRequestOrmEntity).findOneByOrFail({ id: second });

    // The unique index refuses the second assignment after the provider row has been locked.
    expect((await startAccept(second, provider.token)).status).toBe(409);

    expect(await t.db.getRepository(ServiceRequestOrmEntity).findOneByOrFail({ id: second })).toEqual(before);
    expect(await storedRequest(first)).toEqual({ status: 'ACCEPTED', providerId: provider.id });
    expect(await activeRequests(provider.id)).toBe(1);
    const [{ open }] = await t.db.query(
      `SELECT count(*)::int AS open FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'`,
    );
    expect(open).toBe(0);
    // NOWAIT fails immediately if anything still holds the row.
    const probe = await hold('SELECT 1 FROM users WHERE id = $1 FOR UPDATE NOWAIT', [provider.id]);
    await probe.rollback();
    expect((await startAvailability(provider.token, false)).status).toBe(200);
    expect(await isAvailable(provider.id)).toBe(false);
  });

  it('always ends in the state of one of the two orders when both calls are sent together', async () => {
    for (let round = 0; round < 15; round++) {
      const [id, provider] = [await newRequestId(), await t.newProvider()];

      const [accepted, changed] = await Promise.all([startAccept(id, provider.token), startAvailability(provider.token, false)]);

      expect(changed.status).toBe(200);
      expect(await isAvailable(provider.id)).toBe(false);
      // Accept first: it succeeds. Availability first: it is rejected. Nothing in between.
      expect([200, 403]).toContain(accepted.status);
      expect(await storedRequest(id)).toEqual(
        accepted.status === 200 ? { status: 'ACCEPTED', providerId: provider.id } : { status: 'PENDING', providerId: null },
      );
    }
  });
});
