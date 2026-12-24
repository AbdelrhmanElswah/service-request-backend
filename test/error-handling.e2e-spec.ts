import { REQUEST_REPOSITORY } from '../src/requests/domain/request.repository';
import { ServiceRequestOrmEntity } from '../src/requests/infrastructure/service-request.orm-entity';
import { UserOrmEntity } from '../src/users/infrastructure/user.orm-entity';
import { bearer, bootTestApp, TestApp } from './support/app';
import { holdOpenTransaction } from './support/in-flight-accept';

/**
 * What the API answers when it cannot finish: a lock it has to wait for too long, an
 * unexpected database error, a body it will not read. The application runs with a short lock
 * timeout here, so a lock held by the test is enough to hit the limit; nothing depends on timing.
 */
describe('lock waits and unexpected errors', () => {
  let t: TestApp;
  let customer: string;
  const configured = process.env.DB_LOCK_TIMEOUT_MS;
  const coords = { pickupLat: 30.04, pickupLng: 31.23, destinationLat: 30.06, destinationLng: 31.25 };
  const held: { rollback: () => Promise<void> }[] = [];
  const busy = {
    statusCode: 503,
    message: 'The operation could not be completed right now, please retry',
    error: 'Service Unavailable',
  };

  const newRequestId = async (): Promise<string> =>
    (await t.api().post('/requests').set(bearer(customer)).send(coords).expect(201)).body.id;
  const accept = (id: string, token: string) => t.api().post(`/requests/${id}/accept`).set(bearer(token));
  const setAvailability = (token: string, isAvailable: boolean) =>
    t.api().patch('/providers/me/availability').set(bearer(token)).send({ isAvailable });
  const hold = async (sql: string, params: unknown[]) => {
    const transaction = await holdOpenTransaction(t.db, sql, params);
    held.push(transaction);
    return transaction;
  };
  const holdProvider = (id: string) => hold('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id]);
  const holdRequest = (id: string) => hold('SELECT 1 FROM service_requests WHERE id = $1 FOR UPDATE', [id]);
  const row = (id: string) => t.db.getRepository(ServiceRequestOrmEntity).findOneByOrFail({ id });
  const isAvailable = async (id: string) => (await t.db.getRepository(UserOrmEntity).findOneByOrFail({ id })).isAvailable;
  /** Sessions other than the test's own lock holder that were left inside a transaction. */
  const abandonedTransactions = async (holderPid: number): Promise<number> =>
    (
      await t.db.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND state LIKE 'idle in transaction%' AND pid <> $1`,
        [holderPid],
      )
    )[0].n;

  beforeAll(async () => {
    process.env.DB_LOCK_TIMEOUT_MS = '300';
    t = await bootTestApp();
    t.app.useLogger(false); // the 500 test logs the error it provokes
    customer = await t.tokenFor('customer1@example.com');
  });
  afterEach(async () => {
    for (const transaction of held.splice(0)) await transaction.rollback();
  });
  afterAll(async () => {
    if (configured === undefined) delete process.env.DB_LOCK_TIMEOUT_MS;
    else process.env.DB_LOCK_TIMEOUT_MS = configured;
    await t.app.close();
  });

  describe('a lock that is not released in time', () => {
    it('is waited for no longer than the configured limit', async () => {
      expect(await t.db.query('SHOW lock_timeout')).toEqual([{ lock_timeout: '300ms' }]);
    });

    it('ends an accept that cannot lock the provider with 503 and changes nothing', async () => {
      const [id, provider] = [await newRequestId(), await t.newProvider()];
      const before = await row(id);
      const lock = await holdProvider(provider.id);

      const res = await accept(id, provider.token);

      expect({ status: res.status, body: res.body }).toEqual({ status: 503, body: busy });
      expect(await row(id)).toEqual(before);
      expect(await abandonedTransactions(lock.pid)).toBe(0);
      // Nothing is left broken: the same call succeeds once the lock is gone.
      await lock.rollback();
      expect((await accept(id, provider.token)).status).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'ACCEPTED', providerId: provider.id });
    });

    it('ends an accept that cannot lock the request with 503 and releases the provider lock it had taken', async () => {
      const [id, provider] = [await newRequestId(), await t.newProvider()];
      const before = await row(id);
      const lock = await holdRequest(id);

      const res = await accept(id, provider.token);

      expect({ status: res.status, body: res.body }).toEqual({ status: 503, body: busy });
      expect(await abandonedTransactions(lock.pid)).toBe(0);
      // NOWAIT fails at once if the rolled-back accept still held the provider row.
      await (await hold('SELECT 1 FROM users WHERE id = $1 FOR UPDATE NOWAIT', [provider.id])).rollback();
      await lock.rollback();
      expect(await row(id)).toEqual(before);
    });

    it('ends an availability change that cannot lock the provider with 503 and changes nothing', async () => {
      const provider = await t.newProvider();
      const lock = await holdProvider(provider.id);

      const res = await setAvailability(provider.token, false);

      expect({ status: res.status, body: res.body }).toEqual({ status: 503, body: busy });
      await lock.rollback();
      expect(await isAvailable(provider.id)).toBe(true);
      expect((await setAvailability(provider.token, false)).status).toBe(200);
      expect(await isAvailable(provider.id)).toBe(false);
    });

    it.each(['cancel', 'complete'] as const)('ends a %s that cannot lock the request with 503 and changes nothing', async (action) => {
      const [id, provider] = [await newRequestId(), await t.newProvider()];
      if (action === 'complete') expect((await accept(id, provider.token)).status).toBe(200);
      const before = await row(id);
      const lock = await holdRequest(id);

      const res = await t.api().post(`/requests/${id}/${action}`).set(bearer(action === 'cancel' ? customer : provider.token));

      expect({ status: res.status, body: res.body }).toEqual({ status: 503, body: busy });
      await lock.rollback();
      expect(await row(id)).toEqual(before);
    });
  });

  describe('errors the client did not cause or cannot fix', () => {
    it('answers a database error with a plain 500 that says nothing about the database', async () => {
      // A genuine PostgreSQL error, raised where the insert would run. (A token for a user that
      // does not exist used to cause one; the guard now answers that with 401.)
      const databaseError: Error = await t.db.query(`SELECT 1 / 0 AS "leaked from service_requests"`).catch((e) => e);
      const failing = jest.spyOn(t.app.get(REQUEST_REPOSITORY), 'create').mockRejectedValueOnce(databaseError);
      const before = await t.db.getRepository(ServiceRequestOrmEntity).count();

      const res = await t.api().post('/requests').set(bearer(customer)).send(coords);
      failing.mockRestore();

      expect(databaseError.message).toMatch(/division by zero/);

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ statusCode: 500, message: 'Internal server error', error: 'Internal Server Error' });
      expect(res.text).not.toMatch(/violat|constraint|foreign|service_requests|users|QueryFailed|typeorm|\.ts|\.js/i);
      expect(await t.db.getRepository(ServiceRequestOrmEntity).count()).toBe(before);
    });

    it('answers a body it will not read in the same shape as every other error', async () => {
      const tooLarge = await t
        .api()
        .post('/requests')
        .set(bearer(customer))
        .send({ ...coords, padding: 'x'.repeat(200_000) });
      const notJson = await t
        .api()
        .post('/requests')
        .set(bearer(customer))
        .set('Content-Type', 'application/json')
        .send('{"pickupLat":');

      const wrongCharset = await t
        .api()
        .post('/requests')
        .set(bearer(customer))
        .set('Content-Type', 'application/json; charset=nope')
        .send('{}');

      expect(tooLarge.body).toEqual({ statusCode: 413, message: 'request entity too large', error: 'Payload Too Large' });
      expect(wrongCharset.body).toEqual({ statusCode: 415, message: expect.any(String), error: 'Unsupported Media Type' });
      expect(notJson.body).toEqual({ statusCode: 400, message: expect.any(String), error: 'Bad Request' });
    });
  });
});
