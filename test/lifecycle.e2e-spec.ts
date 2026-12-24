import { ServiceRequestOrmEntity } from '../src/requests/infrastructure/service-request.orm-entity';
import { bearer, bootTestApp, TestApp } from './support/app';

type Status = 'PENDING' | 'ACCEPTED' | 'COMPLETED' | 'CANCELLED';
type Action = 'accept' | 'complete' | 'cancel';
type Caller = 'provider' | 'otherProvider' | 'customer' | 'otherCustomer';

/**
 * Every action against every status, by the party it belongs to and by an outsider.
 * A request moves only along PENDING -> ACCEPTED -> COMPLETED and PENDING -> CANCELLED.
 * Whatever is refused must leave the stored row exactly as it was, timestamps included.
 *
 * "provider" is the provider the request is assigned to; for a request that has none it is
 * an available provider with no other request. Calls with the wrong role are covered in
 * auth-availability.e2e-spec.ts.
 */
describe('request lifecycle', () => {
  let t: TestApp;
  let tokens: Record<'customer' | 'otherCustomer', string>;
  const coords = { pickupLat: 30.04, pickupLng: 31.23, destinationLat: 30.06, destinationLng: 31.25 };

  const call = (action: Action, id: string, token: string) => t.api().post(`/requests/${id}/${action}`).set(bearer(token));
  const row = (id: string) => t.db.getRepository(ServiceRequestOrmEntity).findOneByOrFail({ id });
  const newRequestId = async (): Promise<string> =>
    (await t.api().post('/requests').set(bearer(tokens.customer)).send(coords).expect(201)).body.id;
  const list = async (token: string): Promise<{ id: string; status: Status }[]> =>
    (await t.api().get('/requests').query({ limit: 100 }).set(bearer(token)).expect(200)).body.items;

  /** A request brought to the given status through the API, with the provider involved. */
  const requestIn = async (status: Status) => {
    const [id, provider] = [await newRequestId(), await t.newProvider()];
    if (status === 'CANCELLED') await call('cancel', id, tokens.customer).expect(200);
    if (status === 'ACCEPTED' || status === 'COMPLETED') await call('accept', id, provider.token).expect(200);
    if (status === 'COMPLETED') await call('complete', id, provider.token).expect(200);
    return { id, provider };
  };

  beforeAll(async () => {
    t = await bootTestApp();
    tokens = {
      customer: await t.tokenFor('customer1@example.com'),
      otherCustomer: await t.tokenFor('customer2@example.com'),
    };
  });
  afterAll(() => t.app.close());

  // status, action, caller, HTTP status, status afterwards
  const cases: [Status, Action, Caller, number, Status][] = [
    ['PENDING', 'accept', 'provider', 200, 'ACCEPTED'],
    ['PENDING', 'complete', 'provider', 404, 'PENDING'],
    ['PENDING', 'cancel', 'customer', 200, 'CANCELLED'],
    ['PENDING', 'cancel', 'otherCustomer', 404, 'PENDING'],

    ['ACCEPTED', 'accept', 'provider', 200, 'ACCEPTED'], // a repeat by the holder changes nothing
    ['ACCEPTED', 'accept', 'otherProvider', 409, 'ACCEPTED'],
    ['ACCEPTED', 'complete', 'provider', 200, 'COMPLETED'],
    ['ACCEPTED', 'complete', 'otherProvider', 404, 'ACCEPTED'],
    ['ACCEPTED', 'cancel', 'customer', 409, 'ACCEPTED'],
    ['ACCEPTED', 'cancel', 'otherCustomer', 404, 'ACCEPTED'],

    ['COMPLETED', 'accept', 'provider', 409, 'COMPLETED'],
    ['COMPLETED', 'accept', 'otherProvider', 409, 'COMPLETED'],
    ['COMPLETED', 'complete', 'provider', 409, 'COMPLETED'],
    ['COMPLETED', 'complete', 'otherProvider', 404, 'COMPLETED'],
    ['COMPLETED', 'cancel', 'customer', 409, 'COMPLETED'],
    ['COMPLETED', 'cancel', 'otherCustomer', 404, 'COMPLETED'],

    ['CANCELLED', 'accept', 'provider', 409, 'CANCELLED'],
    ['CANCELLED', 'complete', 'provider', 404, 'CANCELLED'],
    ['CANCELLED', 'cancel', 'customer', 409, 'CANCELLED'],
    ['CANCELLED', 'cancel', 'otherCustomer', 404, 'CANCELLED'],
  ];

  it.each(cases)('%s: %s by the %s answers %i and leaves it %s', async (status, action, caller, http, after) => {
    const { id, provider } = await requestIn(status);
    const token =
      caller === 'provider' ? provider.token : caller === 'otherProvider' ? (await t.newProvider()).token : tokens[caller];
    const before = await row(id);

    const res = await call(action, id, token);

    expect(res.status).toBe(http);
    if (after === status) {
      expect(await row(id)).toEqual(before);
    } else {
      expect(res.body).toMatchObject({ id, status: after });
      expect(await row(id)).toMatchObject({ status: after, customerId: before.customerId });
    }
  });

  it('frees a provider for the next request by completing, not by anything else', async () => {
    const [first, second, provider] = [await newRequestId(), await newRequestId(), await t.newProvider()];
    await call('accept', first, provider.token).expect(200);

    await call('accept', second, provider.token).expect(409);
    expect(await row(second)).toMatchObject({ status: 'PENDING', providerId: null });

    await call('complete', first, provider.token).expect(200);
    await call('accept', second, provider.token).expect(200);
    expect(await row(first)).toMatchObject({ status: 'COMPLETED', providerId: provider.id });
    expect(await row(second)).toMatchObject({ status: 'ACCEPTED', providerId: provider.id });
  });

  it('offers a provider only open requests besides their own, and keeps the history of the rest', async () => {
    const open = await newRequestId();
    const [takenByOther, doneByOther, cancelled, mine] = [
      (await requestIn('ACCEPTED')).id,
      (await requestIn('COMPLETED')).id,
      (await requestIn('CANCELLED')).id,
      await newRequestId(),
    ];
    const provider = await t.newProvider();
    await call('accept', mine, provider.token).expect(200);

    const offered = await list(provider.token);
    const ids = offered.map((request) => request.id);

    expect(ids).toEqual(expect.arrayContaining([open, mine]));
    expect(ids).not.toContain(takenByOther);
    expect(ids).not.toContain(doneByOther);
    expect(ids).not.toContain(cancelled);
    expect(offered.filter((request) => request.id !== mine).every((request) => request.status === 'PENDING')).toBe(true);
    // Leaving the list of open requests is not deletion: the customer still has every one of them.
    const history = new Map((await list(tokens.customer)).map((request) => [request.id, request.status]));
    expect([open, takenByOther, doneByOther, cancelled, mine].map((id) => history.get(id))).toEqual([
      'PENDING',
      'ACCEPTED',
      'COMPLETED',
      'CANCELLED',
      'ACCEPTED',
    ]);
  });

  describe('a request whose creator is a provider', () => {
    // The API cannot create this: an account has one role. It stands for data written before a
    // role was changed, or by another path.
    const ownRequest = async (creatorId: string): Promise<string> =>
      (
        await t.db.query(
          `INSERT INTO service_requests (customer_id, pickup_lat, pickup_lng, destination_lat, destination_lng)
           VALUES ($1, 30.04, 31.23, 30.06, 31.25) RETURNING id`,
          [creatorId],
        )
      )[0].id;

    it('cannot be accepted by its creator, and can be by anyone else', async () => {
      const [creator, other] = [await t.newProvider(), await t.newProvider()];
      const id = await ownRequest(creator.id);
      const before = await row(id);

      const res = await call('accept', id, creator.token);

      expect({ status: res.status, body: res.body }).toEqual({
        status: 403,
        body: { statusCode: 403, message: 'You cannot accept your own request', error: 'Forbidden' },
      });
      expect(await row(id)).toEqual(before);
      await call('accept', id, other.token).expect(200);
      expect(await row(id)).toMatchObject({ status: 'ACCEPTED', providerId: other.id });
    });

    it('cannot be assigned to its creator by SQL that bypasses the API either', async () => {
      const creator = await t.newProvider();
      const id = await ownRequest(creator.id);

      await expect(
        t.db.query(`UPDATE service_requests SET status = 'ACCEPTED', provider_id = customer_id WHERE id = $1`, [id]),
      ).rejects.toThrow(/provider_is_not_customer/);
      expect(await row(id)).toMatchObject({ status: 'PENDING', providerId: null });
    });
  });
});
