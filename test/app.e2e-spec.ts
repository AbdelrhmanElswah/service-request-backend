import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AppModule } from '../src/app.module';
import { ServiceRequestOrmEntity as ServiceRequest } from '../src/requests/infrastructure/service-request.orm-entity';
import { seed, SEED_PASSWORD } from '../src/database/seed';
import { Role } from '../src/shared/domain/actor';
import { UserOrmEntity as User } from '../src/users/infrastructure/user.orm-entity';

// Runs against the real Postgres database in TEST_DATABASE_URL. Nothing is mocked.
describe('Service request API', () => {
  let app: INestApplication;
  let db: DataSource;
  let customer: string;
  let otherCustomer: string;
  let userCount = 0;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const coords = { pickupLat: 30.04, pickupLng: 31.23, destinationLat: 30.06, destinationLng: 31.25 };

  const login = async (email: string, password = SEED_PASSWORD) =>
    api().post('/auth/login').send({ email, password });

  /** A fresh provider per test keeps tests independent. The token is signed directly to skip bcrypt. */
  const newProvider = async (isAvailable = true) => {
    const user = await db.getRepository(User).save({
      email: `test-provider-${++userCount}@example.com`,
      passwordHash: 'not-a-real-hash',
      role: Role.PROVIDER,
      isAvailable,
    });
    return { id: user.id, token: await app.get(JwtService).signAsync({ sub: user.id, role: user.role }) };
  };

  const newRequest = async (token = customer): Promise<ServiceRequest> =>
    (await api().post('/requests').set(auth(token)).send(coords).expect(201)).body;

  const accept = (id: string, token: string) => api().post(`/requests/${id}/accept`).set(auth(token));
  const complete = (id: string, token: string) => api().post(`/requests/${id}/complete`).set(auth(token));
  const cancel = (id: string, token: string) => api().post(`/requests/${id}/cancel`).set(auth(token));
  const listIds = async (token: string): Promise<string[]> =>
    (await api().get('/requests').set(auth(token)).expect(200)).body.items.map((r: ServiceRequest) => r.id);
  const stored = (id: string) => db.getRepository(ServiceRequest).findOneByOrFail({ id });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Listen once up front: supertest would otherwise try to start the server for every parallel request.
    await app.listen(0);
    db = app.get(DataSource);
    await db.query('TRUNCATE service_requests, users CASCADE');
    await seed(db);
    customer = (await login('customer1@example.com')).body.accessToken;
    otherCustomer = (await login('customer2@example.com')).body.accessToken;
  });

  afterAll(() => app.close());

  it('runs against a real PostgreSQL server', async () => {
    expect(db.options.type).toBe('postgres');
    const [{ version }] = await db.query('SELECT version()');
    expect(version).toMatch(/^PostgreSQL/);
  });

  describe('authentication and validation', () => {
    it('logs a seeded user in and rejects a wrong password', async () => {
      expect((await login('provider1@example.com')).status).toBe(200);
      expect((await login('provider1@example.com', 'wrong')).status).toBe(401);
    });

    it('rejects requests without a valid token', async () => {
      await api().get('/requests').expect(401);
      await api().get('/requests').set(auth('garbage')).expect(401);
    });

    it('rejects invalid input', async () => {
      await api().post('/requests').set(auth(customer)).send({ ...coords, pickupLat: 91 }).expect(400);
      await api().post('/requests').set(auth(customer)).send({ ...coords, status: 'ACCEPTED' }).expect(400);
      await accept('not-a-uuid', (await newProvider()).token).expect(400);
    });
  });

  describe('creation and acceptance', () => {
    it('lets a customer create a request and an available provider accept it', async () => {
      const provider = await newProvider();
      const created = await newRequest();
      expect(created).toMatchObject({ status: 'PENDING', providerId: null, ...coords });

      expect(await listIds(provider.token)).toContain(created.id);
      const res = await accept(created.id, provider.token).expect(200);
      expect(res.body).toMatchObject({ id: created.id, status: 'ACCEPTED', providerId: provider.id });
    });

    it('does not let an unavailable provider see or accept pending requests', async () => {
      const provider = await newProvider(false);
      const { id } = await newRequest();

      expect(await listIds(provider.token)).not.toContain(id);
      await accept(id, provider.token).expect(403);

      await api().patch('/providers/me/availability').set(auth(provider.token)).send({ isAvailable: true }).expect(200);
      await accept(id, provider.token).expect(200);
    });
  });

  describe('assignment integrity', () => {
    it('lets exactly one of ten simultaneous providers win a request', async () => {
      const providers = await Promise.all(Array.from({ length: 10 }, () => newProvider()));
      const { id } = await newRequest();

      const statuses = (await Promise.all(providers.map((p) => accept(id, p.token)))).map((r) => r.status);

      expect(statuses.filter((s) => s === 200)).toHaveLength(1);
      expect(statuses.filter((s) => s === 409)).toHaveLength(9);
      const winner = providers[statuses.indexOf(200)];
      expect(await stored(id)).toMatchObject({ status: 'ACCEPTED', providerId: winner.id });
      // None of the nine losers ended up holding anything.
      const held = await db.getRepository(ServiceRequest).findBy({ providerId: In(providers.map((p) => p.id)) });
      expect(held.map((r) => r.id)).toEqual([id]);
    });

    it('returns the existing assignment when the same provider accepts again', async () => {
      const provider = await newProvider();
      const { id } = await newRequest();

      const first = await accept(id, provider.token).expect(200);
      const second = await accept(id, provider.token).expect(200);

      // Identical body, including updatedAt: the retry wrote nothing.
      expect(second.body).toEqual(first.body);
      expect(second.body).toMatchObject({ id, status: 'ACCEPTED', providerId: provider.id });
      expect(await db.getRepository(ServiceRequest).countBy({ providerId: provider.id })).toBe(1);
    });

    it('treats parallel repeated accepts by the same provider as one assignment', async () => {
      const provider = await newProvider();
      const { id } = await newRequest();

      const responses = await Promise.all(Array.from({ length: 5 }, () => accept(id, provider.token)));

      expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect(await db.getRepository(ServiceRequest).countBy({ providerId: provider.id })).toBe(1);
    });

    it('stops a provider from holding two active requests, even when accepting in parallel', async () => {
      const provider = await newProvider();
      const requests = await Promise.all(Array.from({ length: 5 }, () => newRequest()));

      const statuses = (await Promise.all(requests.map((r) => accept(r.id, provider.token)))).map((r) => r.status);

      expect(statuses.filter((s) => s === 200)).toHaveLength(1);
      expect(statuses.filter((s) => s === 409)).toHaveLength(4);
      expect(await db.getRepository(ServiceRequest).countBy({ providerId: provider.id })).toBe(1);

      // Completing the active request frees the provider for the next one.
      const active = requests[statuses.indexOf(200)];
      const next = requests[statuses.indexOf(409)];
      await complete(active.id, provider.token).expect(200);
      await accept(next.id, provider.token).expect(200);
    });

    it('is enforced by the database itself when the API is bypassed with raw SQL', async () => {
      const provider = await newProvider();
      const [first, second] = [await newRequest(), await newRequest()];
      const update = (set: string, id: string) =>
        db.query(`UPDATE service_requests SET ${set} WHERE id = $1`, [id]);
      const mine = `provider_id = '${provider.id}'`;

      await update(`status = 'ACCEPTED', ${mine}`, first.id);

      // A provider cannot hold two ACCEPTED requests.
      await expect(update(`status = 'ACCEPTED', ${mine}`, second.id)).rejects.toThrow(
        /one_active_request_per_provider/,
      );
      // A request cannot be ACCEPTED or COMPLETED without a provider.
      await expect(update(`status = 'ACCEPTED'`, second.id)).rejects.toThrow(/provider_matches_status/);
      await expect(update(`status = 'COMPLETED'`, second.id)).rejects.toThrow(/provider_matches_status/);
      // A PENDING or CANCELLED request cannot carry a provider.
      await expect(update(mine, second.id)).rejects.toThrow(/provider_matches_status/);
      await expect(update(`status = 'CANCELLED', ${mine}`, second.id)).rejects.toThrow(
        /provider_matches_status/,
      );

      expect(await stored(second.id)).toMatchObject({ status: 'PENDING', providerId: null });
    });
  });

  describe('authorization', () => {
    it('enforces roles', async () => {
      const provider = await newProvider();
      const { id } = await newRequest();

      await api().post('/requests').set(auth(provider.token)).send(coords).expect(403);
      await accept(id, customer).expect(403);
      await cancel(id, provider.token).expect(403);
      await api().patch('/providers/me/availability').set(auth(customer)).send({ isAvailable: true }).expect(403);
    });

    it('hides a request from unrelated customers and providers', async () => {
      const [assigned, outsider] = [await newProvider(), await newProvider()];
      const { id } = await newRequest();

      expect(await listIds(otherCustomer)).not.toContain(id);
      await cancel(id, otherCustomer).expect(404);

      await accept(id, assigned.token).expect(200);
      expect(await listIds(outsider.token)).not.toContain(id);
      await complete(id, outsider.token).expect(404);

      expect(await stored(id)).toMatchObject({ status: 'ACCEPTED', providerId: assigned.id });
      expect(await listIds(customer)).toContain(id);
      expect(await listIds(assigned.token)).toContain(id);
    });
  });

  describe('status transitions', () => {
    it('allows Pending -> Accepted -> Completed and nothing after that', async () => {
      const [provider, outsider] = [await newProvider(), await newProvider()];
      const { id } = await newRequest();

      await accept(id, provider.token).expect(200);
      await cancel(id, customer).expect(409);

      expect((await complete(id, provider.token).expect(200)).body.status).toBe('COMPLETED');
      await complete(id, provider.token).expect(409);
      await cancel(id, customer).expect(409);
      await accept(id, provider.token).expect(409);
      await accept(id, outsider.token).expect(409);
      expect((await stored(id)).status).toBe('COMPLETED');
    });

    it('allows Pending -> Cancelled and nothing after that', async () => {
      const provider = await newProvider();
      const { id } = await newRequest();

      await complete(id, provider.token).expect(404); // never assigned to this provider
      expect((await cancel(id, customer).expect(200)).body.status).toBe('CANCELLED');
      await cancel(id, customer).expect(409);
      await accept(id, provider.token).expect(409);
      expect(await stored(id)).toMatchObject({ status: 'CANCELLED', providerId: null });
    });
  });
});
