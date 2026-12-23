import { randomUUID } from 'node:crypto';
import { bearer, bootTestApp, TestApp } from './support/app';

// GET /requests/:id: who may read a single request.
describe('GET /requests/:id', () => {
  let t: TestApp;
  let customer: string;
  let otherCustomer: string;
  const coords = { pickupLat: 30.04, pickupLng: 31.23, destinationLat: 30.06, destinationLng: 31.25 };

  const newRequest = async () =>
    (await t.api().post('/requests').set(bearer(customer)).send(coords).expect(201)).body;
  const get = (id: string, token: string) => t.api().get(`/requests/${id}`).set(bearer(token));
  const accept = (id: string, token: string) => t.api().post(`/requests/${id}/accept`).set(bearer(token)).expect(200);

  beforeAll(async () => {
    t = await bootTestApp();
    customer = await t.tokenFor('customer1@example.com');
    otherCustomer = await t.tokenFor('customer2@example.com');
  });
  afterAll(() => t.app.close());

  it('returns the request to the customer who created it, in the same shape as the other endpoints', async () => {
    const created = await newRequest();

    expect((await get(created.id, customer).expect(200)).body).toEqual(created);
  });

  // created_at and updated_at once had different precisions, and a new request could report
  // a createdAt one millisecond after its updatedAt. That happened to about half of all rows.
  it('reports equal timestamps for a new request and never an update before the creation', async () => {
    const provider = await t.newProvider();
    const created = await Promise.all(Array.from({ length: 20 }, newRequest));

    for (const request of created) expect(request.updatedAt).toBe(request.createdAt);

    const accepted = (await accept(created[0].id, provider.token)).body;
    expect(accepted.createdAt).toBe(created[0].createdAt);
    expect(Date.parse(accepted.updatedAt)).toBeGreaterThanOrEqual(Date.parse(accepted.createdAt));
  });

  it('hides a request from another customer behind the same 404 as a missing one', async () => {
    const { id } = await newRequest();
    const notFound = { statusCode: 404, message: 'Request not found', error: 'Not Found' };

    expect((await get(id, otherCustomer).expect(404)).body).toEqual(notFound);
    expect((await get(randomUUID(), customer).expect(404)).body).toEqual(notFound);
  });

  it('shows an open request to an available provider and hides it from an unavailable one', async () => {
    const { id } = await newRequest();

    await get(id, (await t.newProvider(true)).token).expect(200);
    await get(id, (await t.newProvider(false)).token).expect(404);
  });

  it('shows an assigned request to its provider only, even after they become unavailable', async () => {
    const { id } = await newRequest();
    const [assigned, outsider] = [await t.newProvider(), await t.newProvider()];
    await accept(id, assigned.token);

    await t.api().patch('/providers/me/availability').set(bearer(assigned.token)).send({ isAvailable: false }).expect(200);

    expect((await get(id, assigned.token).expect(200)).body).toMatchObject({ status: 'ACCEPTED', providerId: assigned.id });
    await get(id, outsider.token).expect(404);
    await get(id, customer).expect(200);
  });

  it('hides a cancelled request from every provider', async () => {
    const { id } = await newRequest();
    await t.api().post(`/requests/${id}/cancel`).set(bearer(customer)).expect(200);

    await get(id, (await t.newProvider()).token).expect(404);
    expect((await get(id, customer).expect(200)).body.status).toBe('CANCELLED');
  });

  it('rejects a malformed id and an anonymous caller', async () => {
    await get('not-a-uuid', customer).expect(400);
    await t.api().get(`/requests/${randomUUID()}`).expect(401);
  });
});
