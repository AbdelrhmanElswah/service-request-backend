import { ServiceRequestOrmEntity } from '../src/requests/infrastructure/service-request.orm-entity';
import { UserOrmEntity } from '../src/users/infrastructure/user.orm-entity';
import { bearer, bootTestApp, TestApp } from './support/app';
import { holdOpenTransaction, waitUntilWaiting } from './support/in-flight-accept';

/**
 * Two instances of the application on one database, as behind a load balancer.
 *
 * Each has its own HTTP server, module graph and connection pool; the only thing they share is
 * PostgreSQL. The guarantees rest on row locks and constraints there, so they must hold no
 * matter which instance a call reaches. The instances run in one process here: they keep no
 * state in memory, so that is the same as two processes as far as the database can tell.
 */
describe('two application instances on one database', () => {
  let a: TestApp;
  let b: TestApp;
  let customer: string;
  const coords = { pickupLat: 30.04, pickupLng: 31.23, destinationLat: 30.06, destinationLng: 31.25 };
  const held: { rollback: () => Promise<void> }[] = [];

  const newRequestId = async (): Promise<string> =>
    (await a.api().post('/requests').set(bearer(customer)).send(coords).expect(201)).body.id;
  // .then() makes supertest send the request now instead of when it is awaited.
  const startAccept = (on: TestApp, id: string, token: string) =>
    on.api().post(`/requests/${id}/accept`).set(bearer(token)).then((res) => res);
  const holdRequest = async (id: string) => {
    const transaction = await holdOpenTransaction(a.db, 'SELECT 1 FROM service_requests WHERE id = $1 FOR UPDATE', [id]);
    held.push(transaction);
    return transaction;
  };
  const stored = async (id: string) => {
    const { status, providerId } = await a.db.getRepository(ServiceRequestOrmEntity).findOneByOrFail({ id });
    return { status, providerId };
  };
  const activeRequests = (providerId: string) =>
    a.db.getRepository(ServiceRequestOrmEntity).countBy({ providerId, status: 'ACCEPTED' as never });

  beforeAll(async () => {
    a = await bootTestApp();
    b = await bootTestApp({ reset: false });
    customer = await a.tokenFor('customer1@example.com');
  });
  afterEach(async () => {
    for (const transaction of held.splice(0)) await transaction.rollback();
  });
  afterAll(async () => {
    await a.app.close();
    await b.app.close();
  });

  it('are separate servers with separate connection pools, and accept each other\'s tokens', async () => {
    expect(a.app.getHttpServer().address().port).not.toBe(b.app.getHttpServer().address().port);
    expect(a.db).not.toBe(b.db);
    // The lock timeout every instance runs with unless configured otherwise.
    expect(await b.db.query('SHOW lock_timeout')).toEqual([{ lock_timeout: '5s' }]);

    const id = await newRequestId();
    expect((await b.api().get(`/requests/${id}`).set(bearer(customer))).status).toBe(200);
  });

  it('make an availability change on one instance wait for an accept on the other', async () => {
    const [id, provider] = [await newRequestId(), await a.newProvider()];
    const request = await holdRequest(id);

    const accept = startAccept(a, id, provider.token);
    const acceptWaiting = await waitUntilWaiting(a.db, 'UPDATE "service_requests"%');
    const change = b.api().patch('/providers/me/availability').set(bearer(provider.token)).send({ isAvailable: false }).then((res) => res);
    const changeWaiting = await waitUntilWaiting(a.db, 'UPDATE "users"%');

    expect(changeWaiting.blockedBy).toEqual([acceptWaiting.pid]);
    await request.rollback();
    const [accepted, changed] = await Promise.all([accept, change]);

    expect([accepted.status, changed.status]).toEqual([200, 200]);
    expect(await stored(id)).toEqual({ status: 'ACCEPTED', providerId: provider.id });
    expect((await a.db.getRepository(UserOrmEntity).findOneByOrFail({ id: provider.id })).isAvailable).toBe(false);
  });

  it('give one request to one provider when each instance receives an accept for it', async () => {
    const [id, first, second] = [await newRequestId(), await a.newProvider(), await a.newProvider()];
    const request = await holdRequest(id);

    const onA = startAccept(a, id, first.token);
    const firstWaiting = await waitUntilWaiting(a.db, 'UPDATE "service_requests"%');
    const onB = startAccept(b, id, second.token);
    // Go on only once both accepts are waiting for the request row, one on each instance.
    let waiting = 0;
    for (let attempt = 0; attempt < 250 && waiting < 2; attempt++) {
      [{ waiting }] = await a.db.query(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE 'UPDATE "service_requests"%'`,
      );
      if (waiting < 2) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(waiting).toBe(2);
    expect(firstWaiting.blockedBy).toEqual([request.pid]);
    await request.rollback();
    const results = await Promise.all([onA, onB]);

    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    const winner = results[0].status === 200 ? first : second;
    expect(await stored(id)).toEqual({ status: 'ACCEPTED', providerId: winner.id });
    expect((await activeRequests(first.id)) + (await activeRequests(second.id))).toBe(1);
  });

  it('give one provider one request when they accept a different one on each instance', async () => {
    const [first, second, provider] = [await newRequestId(), await newRequestId(), await a.newProvider()];
    const request = await holdRequest(first);

    const onA = startAccept(a, first, provider.token);
    const firstWaiting = await waitUntilWaiting(a.db, 'UPDATE "service_requests"%');
    const onB = startAccept(b, second, provider.token);
    const secondWaiting = await waitUntilWaiting(a.db, 'SELECT%FROM users%FOR UPDATE%');

    // The accept on instance B waits for the provider lock held by the accept on instance A.
    expect(secondWaiting.blockedBy).toEqual([firstWaiting.pid]);
    await request.rollback();
    const [won, lost] = await Promise.all([onA, onB]);

    expect([won.status, lost.status]).toEqual([200, 409]);
    expect(await stored(first)).toEqual({ status: 'ACCEPTED', providerId: provider.id });
    expect(await stored(second)).toEqual({ status: 'PENDING', providerId: null });
    expect(await activeRequests(provider.id)).toBe(1);
  });
});
