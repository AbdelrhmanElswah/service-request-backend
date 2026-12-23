import { encodeCursor } from '../src/shared/application/pagination';
import { bearer, bootTestApp, TestApp } from './support/app';

interface Item {
  id: string;
  customerId: string;
  providerId: string | null;
  status: string;
  createdAt: string;
}
interface PageBody {
  items: Item[];
  nextCursor: string | null;
  hasMore: boolean;
}

// GET /requests with ?limit= and ?cursor=, end to end against the real database.
describe('GET /requests pagination', () => {
  let t: TestApp;
  const coords = { pickupLat: 30.04, pickupLng: 31.23, destinationLat: 30.06, destinationLng: 31.25 };

  const create = async (token: string): Promise<Item> =>
    (await t.api().post('/requests').set(bearer(token)).send(coords).expect(201)).body;
  /** Creates n requests one after another and returns their ids, newest first. */
  const createMany = async (token: string, n: number): Promise<string[]> => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.unshift((await create(token)).id);
    return ids;
  };
  const list = (token: string, query: Record<string, unknown> = {}) =>
    t.api().get('/requests').query(query).set(bearer(token));
  const page = async (token: string, query: Record<string, unknown> = {}): Promise<PageBody> =>
    (await list(token, query).expect(200)).body;
  /** Follows nextCursor to the end and returns every page. */
  const walk = async (token: string, limit: number): Promise<PageBody[]> => {
    const pages: PageBody[] = [];
    let cursor: string | null | undefined;
    do {
      const body: PageBody = await page(token, cursor ? { limit, cursor } : { limit });
      pages.push(body);
      cursor = body.nextCursor;
    } while (cursor);
    return pages;
  };
  const ids = (body: PageBody) => body.items.map((item) => item.id);
  const accept = (id: string, token: string) => t.api().post(`/requests/${id}/accept`).set(bearer(token)).expect(200);

  beforeAll(async () => {
    t = await bootTestApp();
  });
  afterAll(() => t.app.close());

  describe('first page', () => {
    it('returns the newest requests with a cursor when more exist', async () => {
      const customer = await t.newCustomer();
      const created = await createMany(customer.token, 5);

      const body = await page(customer.token, { limit: 2 });

      expect(ids(body)).toEqual(created.slice(0, 2));
      expect(body.hasMore).toBe(true);
      expect(body.nextCursor).toEqual(expect.stringMatching(/^[A-Za-z0-9_-]+$/));
    });

    it('returns items in the same shape as the other endpoints', async () => {
      const customer = await t.newCustomer();
      const created = await create(customer.token);

      expect(await page(customer.token)).toEqual({ items: [created], nextCursor: null, hasMore: false });
    });

    it('defaults to 20 items and accepts up to 100', async () => {
      const customer = await t.newCustomer();
      await createMany(customer.token, 21);

      const byDefault = await page(customer.token);
      expect(byDefault.items).toHaveLength(20);
      expect(byDefault.hasMore).toBe(true);

      const all = await page(customer.token, { limit: 100 });
      expect(all.items).toHaveLength(21);
      expect(all).toMatchObject({ hasMore: false, nextCursor: null });
    });
  });

  describe('subsequent pages', () => {
    it('walks the whole list without repeating or skipping a request', async () => {
      const customer = await t.newCustomer();
      const created = await createMany(customer.token, 5);

      const pages = await walk(customer.token, 2);

      expect(pages.map((p) => p.items.length)).toEqual([2, 2, 1]);
      expect(pages.map((p) => p.hasMore)).toEqual([true, true, false]);
      expect(pages[2].nextCursor).toBeNull();
      expect(pages.flatMap(ids)).toEqual(created);
    });

    it('ends on the last full page instead of offering an empty one', async () => {
      const customer = await t.newCustomer();
      const created = await createMany(customer.token, 4);

      const pages = await walk(customer.token, 2);

      expect(pages).toHaveLength(2);
      expect(pages[1]).toMatchObject({ hasMore: false, nextCursor: null });
      expect(pages.flatMap(ids)).toEqual(created);
    });

    it('gives the same result when a page is requested again', async () => {
      const customer = await t.newCustomer();
      await createMany(customer.token, 4);
      const { nextCursor } = await page(customer.token, { limit: 2 });

      const first = await page(customer.token, { limit: 2, cursor: nextCursor });
      const again = await page(customer.token, { limit: 2, cursor: nextCursor });

      expect(again).toEqual(first);
    });
  });

  describe('empty results', () => {
    it('returns an empty page for a customer with no requests', async () => {
      const customer = await t.newCustomer();

      expect(await page(customer.token)).toEqual({ items: [], nextCursor: null, hasMore: false });
    });

    it('returns an empty page for a cursor positioned after the oldest request', async () => {
      const customer = await t.newCustomer();
      const [oldest] = [await create(customer.token)];
      await create(customer.token);
      const afterOldest = encodeCursor({ createdAt: new Date(oldest.createdAt), id: oldest.id });

      expect(await page(customer.token, { cursor: afterOldest })).toEqual({ items: [], nextCursor: null, hasMore: false });
    });
  });

  describe('stable ordering', () => {
    it('orders requests created in the same instant by id, each exactly once', async () => {
      const customer = await t.newCustomer();
      const created = await createMany(customer.token, 6);
      await t.db.query(`UPDATE service_requests SET created_at = '2026-01-01T00:00:00.000Z' WHERE customer_id = $1`, [
        customer.id,
      ]);

      const pages = await walk(customer.token, 1);

      const seen = pages.flatMap(ids);
      expect(seen).toEqual([...created].sort().reverse());
      expect(new Set(seen).size).toBe(6);
    });

    it('orders by creation time first, newest first', async () => {
      const customer = await t.newCustomer();
      const created = await createMany(customer.token, 3);
      const body = await page(customer.token);

      expect(ids(body)).toEqual(created);
      const times = body.items.map((item) => Date.parse(item.createdAt));
      expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it('does not shift later pages when a new request arrives while paging', async () => {
      const customer = await t.newCustomer();
      const created = await createMany(customer.token, 4);
      const first = await page(customer.token, { limit: 2 });

      const arrival = await create(customer.token);
      const second = await page(customer.token, { limit: 2, cursor: first.nextCursor });

      // With OFFSET the new row would push the last item of page one onto page two.
      expect(ids(second)).toEqual(created.slice(2));
      expect(ids(second)).not.toContain(arrival.id);
      expect(ids(await page(customer.token, { limit: 1 }))).toEqual([arrival.id]);
    });

    it('stores creation time in milliseconds, the precision a cursor can carry', async () => {
      const customer = await t.newCustomer();
      const { id } = await create(customer.token);

      const [{ micros }] = await t.db.query(
        `SELECT (extract(microseconds FROM created_at)::int % 1000) AS micros FROM service_requests WHERE id = $1`,
        [id],
      );
      expect(micros).toBe(0);
    });
  });

  describe('invalid cursors', () => {
    const encode = (text: string) => Buffer.from(text).toString('base64url');
    const validId = '05bf3c6f-2513-448e-bb17-d6765bb3a9da';

    it.each([
      ['characters outside base64url', '!!!not-base64!!!'],
      ['arbitrary text', encode('hello world')],
      ['an id that is not a UUID', encode('2026-12-23T12:51:26.357Z|42')],
      ['a timestamp that is not a date', encode(`yesterday|${validId}`)],
      ['an impossible date', encode(`2026-02-30T00:00:00.000Z|${validId}`)],
      ['SQL in the id position', encode(`2026-12-23T12:51:26.357Z|' OR 1=1 --`)],
      ['an empty value', ''],
    ])('answers 400 for %s', async (_case, cursor) => {
      const customer = await t.newCustomer();

      const res = await list(customer.token, { cursor }).expect(400);

      expect(res.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
      expect(res.body.message).toContain('cursor must be a nextCursor value returned by a previous page');
    });

    it('answers 400 for a cursor that was cut short or given twice', async () => {
      const customer = await t.newCustomer();
      await createMany(customer.token, 2);
      const { nextCursor } = await page(customer.token, { limit: 1 });

      await list(customer.token, { cursor: nextCursor!.slice(0, -4) }).expect(400);
      await t.api().get(`/requests?cursor=${nextCursor}&cursor=${nextCursor}`).set(bearer(customer.token)).expect(400);
    });
  });

  describe('invalid limits', () => {
    it.each([['0'], ['-1'], ['101'], ['1.5'], ['abc'], [''], ['1e2'], ['0x10'], [' 5'], ['10; DROP TABLE users']])(
      'answers 400 for limit=%p',
      async (limit) => {
        const customer = await t.newCustomer();

        const res = await list(customer.token, { limit }).expect(400);

        expect(res.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
      },
    );

    it('accepts the bounds 1 and 100', async () => {
      const customer = await t.newCustomer();

      await list(customer.token, { limit: 1 }).expect(200);
      await list(customer.token, { limit: 100 }).expect(200);
    });

    it('answers 400 for an unknown query parameter', async () => {
      const customer = await t.newCustomer();

      await list(customer.token, { offset: 10 }).expect(400);
    });
  });

  describe('authorization', () => {
    it('requires a token', async () => {
      await t.api().get('/requests').query({ limit: 2 }).expect(401);
    });

    it('never shows a customer another customer\'s requests, on any page', async () => {
      const [alice, bob] = [await t.newCustomer(), await t.newCustomer()];
      const aliceIds = await createMany(alice.token, 3);
      const bobIds = await createMany(bob.token, 3);

      expect((await walk(alice.token, 2)).flatMap(ids)).toEqual(aliceIds);
      expect((await walk(bob.token, 2)).flatMap(ids)).toEqual(bobIds);
    });

    it('does not let a cursor from one customer reveal anything to another', async () => {
      const [alice, bob] = [await t.newCustomer(), await t.newCustomer()];
      const bobIds = await createMany(bob.token, 2);
      await createMany(alice.token, 3);
      const aliceCursor = (await page(alice.token, { limit: 1 })).nextCursor;

      const body = await page(bob.token, { cursor: aliceCursor });

      // Alice's cursor is only a position in time: Bob still sees nothing but his own rows.
      expect(body.items.every((item) => item.customerId === bob.id)).toBe(true);
      expect(ids(body).every((id) => bobIds.includes(id))).toBe(true);
    });

    it('pages a provider through their own assignments plus open requests while available', async () => {
      const [customer, provider, rival] = [await t.newCustomer(), await t.newProvider(), await t.newProvider()];
      const [mine, taken, open1, open2] = (await createMany(customer.token, 4)).reverse();
      await accept(mine, provider.token);
      await accept(taken, rival.token);

      const seen = (await walk(provider.token, 1)).flatMap(ids);

      expect(seen).toEqual(expect.arrayContaining([mine, open1, open2]));
      expect(seen).not.toContain(taken);
      expect(new Set(seen).size).toBe(seen.length);
      // Newest first across both kinds of row.
      expect(seen.indexOf(open2)).toBeLessThan(seen.indexOf(open1));
      expect(seen.indexOf(open1)).toBeLessThan(seen.indexOf(mine));
    });

    it('pages an unavailable provider through their own assignments only', async () => {
      const [customer, provider] = [await t.newCustomer(), await t.newProvider()];
      const [first, second, open] = (await createMany(customer.token, 3)).reverse();
      await accept(first, provider.token);
      await t.api().post(`/requests/${first}/complete`).set(bearer(provider.token)).expect(200);
      await accept(second, provider.token);
      await t.api().patch('/providers/me/availability').set(bearer(provider.token)).send({ isAvailable: false }).expect(200);

      const pages = await walk(provider.token, 1);

      expect(pages.flatMap(ids)).toEqual([second, first]);
      expect(pages.flatMap(ids)).not.toContain(open);
    });
  });
});
