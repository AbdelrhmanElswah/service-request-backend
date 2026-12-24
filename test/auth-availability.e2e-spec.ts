import { JwtService } from '@nestjs/jwt';
import { Role } from '../src/shared/domain/actor';
import { UserOrmEntity } from '../src/users/infrastructure/user.orm-entity';
import { bearer, bootTestApp, TestApp } from './support/app';

// Login, token checks and provider availability, end to end against the real database.
describe('Authentication and provider availability', () => {
  let t: TestApp;
  const users = () => t.db.getRepository(UserOrmEntity);
  const userByEmail = (email: string) => users().findOneByOrFail({ email });
  const setAvailability = (token: string, body: object) =>
    t.api().patch('/providers/me/availability').set(bearer(token)).send(body);
  const coords = { pickupLat: 30.04, pickupLng: 31.23, destinationLat: 30.06, destinationLng: 31.25 };

  beforeAll(async () => {
    t = await bootTestApp();
  });
  afterAll(() => t.app.close());

  describe('POST /auth/login', () => {
    it('returns an access token that acts as the user who logged in', async () => {
      const res = await t.login('customer1@example.com').expect(200);
      expect(Object.keys(res.body)).toEqual(['accessToken']);

      const created = await t.api().post('/requests').set(bearer(res.body.accessToken)).send(coords).expect(201);
      expect(created.body.customerId).toBe((await userByEmail('customer1@example.com')).id);
    });

    it('carries the role of the account in the token', async () => {
      const provider = await t.tokenFor('provider1@example.com');

      await setAvailability(provider, { isAvailable: false }).expect(200);
      await t.api().post('/requests').set(bearer(provider)).send(coords).expect(403);
    });

    it('answers a wrong password and an unknown email with the same 401 body', async () => {
      const expected = { statusCode: 401, message: 'Invalid credentials', error: 'Unauthorized' };

      expect((await t.login('customer1@example.com', 'wrong').expect(401)).body).toEqual(expected);
      expect((await t.login('nobody@example.com').expect(401)).body).toEqual(expected);
    });

    it('never returns the password hash', async () => {
      const res = await t.login('customer1@example.com').expect(200);
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|password_hash|\$2[aby]\$/);
    });

    it('validates the request body', async () => {
      await t.api().post('/auth/login').send({ email: 'not-an-email', password: 'x' }).expect(400);
      await t.api().post('/auth/login').send({ email: 'customer1@example.com' }).expect(400);
      await t.api().post('/auth/login').send({ email: 'customer1@example.com', password: 'x', role: 'PROVIDER' }).expect(400);
    });
  });

  describe('token checks on protected routes', () => {
    const sign = (payload: object, options?: object) => t.app.get(JwtService).signAsync(payload, options);

    it('rejects a missing token, a wrong scheme and a malformed token', async () => {
      const token = await t.tokenFor('customer1@example.com');

      await t.api().get('/requests').expect(401);
      await t.api().get('/requests').set({ Authorization: `Basic ${token}` }).expect(401);
      await t.api().get('/requests').set({ Authorization: token }).expect(401);
      await t.api().get('/requests').set(bearer('not-a-token')).expect(401);
    });

    it('rejects an expired token and a token signed with another secret', async () => {
      const { id } = await userByEmail('customer1@example.com');
      const payload = { sub: id, role: Role.CUSTOMER };

      await t.api().get('/requests').set(bearer(await sign(payload))).expect(200);
      await t.api().get('/requests').set(bearer(await sign(payload, { expiresIn: -10 }))).expect(401);
      await t.api().get('/requests').set(bearer(await sign(payload, { secret: 'another-secret' }))).expect(401);
    });
  });

  describe('error bodies of the guard', () => {
    const sign = (payload: object, options?: object) => t.app.get(JwtService).signAsync(payload, options);
    const unauthorized = { statusCode: 401, message: 'Missing or invalid access token', error: 'Unauthorized' };
    const forbidden = { statusCode: 403, message: 'You do not have permission to perform this action', error: 'Forbidden' };
    const id = '00000000-0000-4000-8000-000000000000';

    it('answers every kind of unusable token with the same 401 body', async () => {
      const user = await userByEmail('customer1@example.com');
      const payload = { sub: user.id, role: Role.CUSTOMER };
      const valid = await sign(payload);
      const [header, body, signature] = valid.split('.');
      const asProvider = Buffer.from(JSON.stringify({ sub: user.id, role: Role.PROVIDER })).toString('base64url');

      const headers: Record<string, Record<string, string>> = {
        'no header': {},
        'empty header': { Authorization: '' },
        'scheme without a token': { Authorization: 'Bearer' },
        'wrong scheme': { Authorization: `Basic ${valid}` },
        'token without a scheme': { Authorization: valid },
        'not a JWT': bearer('not-a-token'),
        'expired': bearer(await sign(payload, { expiresIn: -10 })),
        'signed with another secret': bearer(await sign(payload, { secret: 'another-secret' })),
        'payload changed after signing': bearer(`${header}.${asProvider}.${signature}`),
        'signature removed': bearer(`${header}.${body}.`),
        'unsigned (alg none)': bearer(`${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${body}.`),
      };
      for (const [name, header] of Object.entries(headers)) {
        const res = await t.api().get('/requests').set(header);
        expect({ name, status: res.status, body: res.body }).toEqual({ name, status: 401, body: unauthorized });
      }
      await t.api().get('/requests').set(bearer(valid)).expect(200);
    });

    // Signed with the real secret, as another service sharing it could: the signature is
    // valid, the claims are not those of an actor of this API.
    it('answers a correctly signed token with invalid claims as 401, on reads and writes alike', async () => {
      const user = await userByEmail('customer1@example.com');
      const requests = () => t.db.query('SELECT count(*)::int AS n FROM service_requests');
      const before = await requests();

      const claims: Record<string, object> = {
        'unknown role': { sub: user.id, role: 'ADMIN' },
        'role in another letter case': { sub: user.id, role: 'customer' },
        'no role': { sub: user.id },
        'several roles': { sub: user.id, role: [Role.CUSTOMER, Role.PROVIDER] },
        'subject not a UUID': { sub: 'abc', role: Role.CUSTOMER },
        'SQL text as subject': { sub: "' OR '1'='1", role: Role.CUSTOMER },
        'no subject': { role: Role.CUSTOMER },
      };
      for (const [name, payload] of Object.entries(claims)) {
        const token = await sign(payload);
        for (const call of [
          t.api().get('/requests').set(bearer(token)),
          t.api().get(`/requests/${id}`).set(bearer(token)),
          t.api().post('/requests').set(bearer(token)).send(coords),
          t.api().post(`/requests/${id}/accept`).set(bearer(token)),
          t.api().patch('/providers/me/availability').set(bearer(token)).send({ isAvailable: true }),
        ]) {
          const res = await call;
          expect({ name, status: res.status, body: res.body }).toEqual({ name, status: 401, body: unauthorized });
        }
      }
      expect(await requests()).toEqual(before);
      expect((await userByEmail('customer1@example.com')).isAvailable).toBe(false);
    });

    // The role in a token is a claim. What counts is the role stored for the user it names.
    describe('a correctly signed token is checked against the stored account', () => {
      const requests = async (): Promise<number> => (await t.db.query('SELECT count(*)::int AS n FROM service_requests'))[0].n;
      const everyRoute = (token: string) => ({
        'list': t.api().get('/requests').set(bearer(token)),
        'get one': t.api().get(`/requests/${id}`).set(bearer(token)),
        'create': t.api().post('/requests').set(bearer(token)).send(coords),
        'accept': t.api().post(`/requests/${id}/accept`).set(bearer(token)),
        'complete': t.api().post(`/requests/${id}/complete`).set(bearer(token)),
        'cancel': t.api().post(`/requests/${id}/cancel`).set(bearer(token)),
        'set availability': t.api().patch('/providers/me/availability').set(bearer(token)).send({ isAvailable: true }),
      });
      const expectUnauthorizedEverywhere = async (token: string) => {
        for (const [route, call] of Object.entries(everyRoute(token))) {
          const res = await call;
          expect({ route, status: res.status, body: res.body }).toEqual({ route, status: 401, body: unauthorized });
        }
      };

      it('accepts a customer token and a provider token that claim the stored role', async () => {
        const [customer, provider] = [await t.newCustomer(), await t.newProvider(false)];
        const asCustomer = await sign({ sub: customer.id, role: Role.CUSTOMER });
        const asProvider = await sign({ sub: provider.id, role: Role.PROVIDER });

        const created = await t.api().post('/requests').set(bearer(asCustomer)).send(coords).expect(201);
        expect(created.body.customerId).toBe(customer.id);
        await t.api().get('/requests').set(bearer(asCustomer)).expect(200);

        expect((await setAvailability(asProvider, { isAvailable: true }).expect(200)).body).toEqual({ id: provider.id, isAvailable: true });
        expect((await t.api().post(`/requests/${created.body.id}/accept`).set(bearer(asProvider)).expect(200)).body.providerId).toBe(provider.id);
      });

      it('rejects a customer whose token claims to be a provider, and changes nothing', async () => {
        const customer = await t.newCustomer();
        const pending = (await t.api().post('/requests').set(bearer(customer.token)).send(coords).expect(201)).body.id;
        const before = await requests();
        const forged = await sign({ sub: customer.id, role: Role.PROVIDER });

        await expectUnauthorizedEverywhere(forged);
        expect((await t.api().post(`/requests/${pending}/accept`).set(bearer(forged))).body).toEqual(unauthorized);

        expect(await users().findOneByOrFail({ id: customer.id })).toMatchObject({ role: Role.CUSTOMER, isAvailable: false });
        expect(await t.db.query('SELECT status, provider_id FROM service_requests WHERE id = $1', [pending])).toEqual([
          { status: 'PENDING', provider_id: null },
        ]);
        expect(await requests()).toBe(before);
      });

      it('rejects a provider whose token claims to be a customer, and creates nothing', async () => {
        const provider = await t.newProvider();
        const before = await requests();

        await expectUnauthorizedEverywhere(await sign({ sub: provider.id, role: Role.CUSTOMER }));

        expect(await requests()).toBe(before);
        // The real token of the same account still works.
        await t.api().get('/requests').set(bearer(provider.token)).expect(200);
      });

      it('rejects the token of a user who has been deleted, with 401 and not a database error', async () => {
        const [customer, provider] = [await t.newCustomer(), await t.newProvider()];
        await t.api().get('/requests').set(bearer(customer.token)).expect(200);
        await t.api().get('/requests').set(bearer(provider.token)).expect(200);
        const before = await requests();

        await users().delete([customer.id, provider.id]);

        await expectUnauthorizedEverywhere(customer.token);
        await expectUnauthorizedEverywhere(provider.token);
        expect(await requests()).toBe(before);
      });
    });

    it('answers a wrong role with the same 403 body on every role-restricted route', async () => {
      const customer = await t.tokenFor('customer1@example.com');
      const provider = await t.tokenFor('provider1@example.com');

      const calls: Record<string, ReturnType<ReturnType<typeof t.api>['post']>> = {
        'provider creates a request': t.api().post('/requests').set(bearer(provider)).send(coords),
        'provider cancels': t.api().post(`/requests/${id}/cancel`).set(bearer(provider)),
        'customer accepts': t.api().post(`/requests/${id}/accept`).set(bearer(customer)),
        'customer completes': t.api().post(`/requests/${id}/complete`).set(bearer(customer)),
        'customer sets availability': t.api().patch('/providers/me/availability').set(bearer(customer)).send({ isAvailable: true }),
      };
      for (const [name, call] of Object.entries(calls)) {
        const res = await call;
        expect({ name, status: res.status, body: res.body }).toEqual({ name, status: 403, body: forbidden });
      }
    });

    it('checks the token before the role, and the role before the body', async () => {
      const provider = await t.tokenFor('provider1@example.com');

      // No token on a provider-only route: 401, not 403.
      expect((await t.api().post(`/requests/${id}/accept`)).body).toEqual(unauthorized);
      // Wrong role with an invalid body: 403, not 400.
      expect((await t.api().post('/requests').set(bearer(provider)).send({ pickupLat: 'x' })).body).toEqual(forbidden);
    });
  });

  describe('PATCH /providers/me/availability', () => {
    it('stores the new status and returns it', async () => {
      const token = await t.tokenFor('provider1@example.com');
      const { id } = await userByEmail('provider1@example.com');

      expect((await setAvailability(token, { isAvailable: true }).expect(200)).body).toEqual({ id, isAvailable: true });
      expect((await userByEmail('provider1@example.com')).isAvailable).toBe(true);

      expect((await setAvailability(token, { isAvailable: false }).expect(200)).body).toEqual({ id, isAvailable: false });
      expect((await userByEmail('provider1@example.com')).isAvailable).toBe(false);
    });

    it('changes only the calling provider', async () => {
      await setAvailability(await t.tokenFor('provider2@example.com'), { isAvailable: true }).expect(200);

      expect((await userByEmail('provider2@example.com')).isAvailable).toBe(true);
      expect((await userByEmail('provider3@example.com')).isAvailable).toBe(false);
    });

    it('rejects an invalid body and leaves the status unchanged', async () => {
      const token = await t.tokenFor('provider3@example.com');

      await setAvailability(token, { isAvailable: 'yes' }).expect(400);
      await setAvailability(token, {}).expect(400);
      await setAvailability(token, { isAvailable: true, role: 'CUSTOMER' }).expect(400);
      expect((await userByEmail('provider3@example.com')).isAvailable).toBe(false);
    });

    it('is closed to customers and to anonymous callers', async () => {
      await setAvailability(await t.tokenFor('customer1@example.com'), { isAvailable: true }).expect(403);
      await t.api().patch('/providers/me/availability').send({ isAvailable: true }).expect(401);
      expect((await userByEmail('customer1@example.com')).isAvailable).toBe(false);
    });
  });
});
