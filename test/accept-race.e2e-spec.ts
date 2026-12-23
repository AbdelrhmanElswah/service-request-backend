import { ServiceRequestOrmEntity } from '../src/requests/infrastructure/service-request.orm-entity';
import { bearer, bootTestApp, TestApp } from './support/app';
import { holdInFlightAccept, waitUntilBlocked } from './support/in-flight-accept';

/**
 * The accept race over HTTP with a forced interleaving. The parallel tests in app.e2e-spec.ts
 * fire real simultaneous requests but depend on timing; here one accept is held mid-flight on
 * the row lock, so the outcome of the second one is the same on every run.
 */
describe('POST /requests/:id/accept while another accept is in flight', () => {
  let t: TestApp;
  let customer: string;
  const coords = { pickupLat: 30.04, pickupLng: 31.23, destinationLat: 30.06, destinationLng: 31.25 };

  const newRequestId = async (): Promise<string> =>
    (await t.api().post('/requests').set(bearer(customer)).send(coords).expect(201)).body.id;
  // .then() makes supertest send the request now instead of when it is awaited.
  const startAccept = (id: string, token: string) =>
    t.api().post(`/requests/${id}/accept`).set(bearer(token)).then((res) => res);
  const stored = (id: string) => t.db.getRepository(ServiceRequestOrmEntity).findOneByOrFail({ id });

  beforeAll(async () => {
    t = await bootTestApp();
    customer = await t.tokenFor('customer1@example.com');
  });
  afterAll(() => t.app.close());

  it('answers 409 and leaves the winner in place once the first accept commits', async () => {
    const id = await newRequestId();
    const [winner, loser] = [await t.newProvider(), await t.newProvider()];
    const inFlight = await holdInFlightAccept(t.db, id, winner.id);

    const attempt = startAccept(id, loser.token);
    await waitUntilBlocked(t.db);
    await inFlight.commit();
    const res = await attempt;

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ statusCode: 409, message: 'Request is no longer available', error: 'Conflict' });
    expect(await stored(id)).toMatchObject({ status: 'ACCEPTED', providerId: winner.id });
  });

  it('answers 200 and assigns the waiting provider if the first accept rolls back', async () => {
    const id = await newRequestId();
    const [abandoned, waiting] = [await t.newProvider(), await t.newProvider()];
    const inFlight = await holdInFlightAccept(t.db, id, abandoned.id);

    const attempt = startAccept(id, waiting.token);
    await waitUntilBlocked(t.db);
    await inFlight.rollback();
    const res = await attempt;

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, status: 'ACCEPTED', providerId: waiting.id });
    expect(await stored(id)).toMatchObject({ status: 'ACCEPTED', providerId: waiting.id });
  });

  it('answers 409 when a cancel is in flight and commits first', async () => {
    const id = await newRequestId();
    const provider = await t.newProvider();
    const runner = t.db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    await runner.query(`UPDATE service_requests SET status = 'CANCELLED' WHERE id = $1 AND status = 'PENDING'`, [id]);

    const attempt = startAccept(id, provider.token);
    await waitUntilBlocked(t.db);
    await runner.commitTransaction();
    await runner.release();
    const res = await attempt;

    expect(res.status).toBe(409);
    expect(await stored(id)).toMatchObject({ status: 'CANCELLED', providerId: null });
  });
});
