import { ConfigModule } from '@nestjs/config';
import { CqrsModule } from '@nestjs/cqrs';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { DatabaseModule } from '../../src/database/database.module';
import { ProviderAlreadyHasActiveRequestError } from '../../src/requests/domain/request.errors';
import { REQUEST_REPOSITORY, RequestRepository } from '../../src/requests/domain/request.repository';
import { CANCELLATION, COMPLETION, RequestStatus } from '../../src/requests/domain/service-request';
import { RequestsModule } from '../../src/requests/requests.module';
import { Coordinates } from '../../src/shared/domain/coordinates';
import { holdInFlightAccept, waitUntilBlocked } from '../support/in-flight-accept';

/**
 * The repository against the real PostgreSQL database, with no HTTP layer in between.
 * Only the Requests module is loaded, with the Users module it imports. Auth is not needed.
 */
describe('TypeOrmRequestRepository', () => {
  let moduleRef: TestingModule;
  let db: DataSource;
  let requests: RequestRepository;
  let customerId: string;
  let userCount = 0;

  const newUser = async (role: 'CUSTOMER' | 'PROVIDER', isAvailable = false): Promise<string> => {
    const [{ id }] = await db.query(
      `INSERT INTO users (email, password_hash, role, is_available) VALUES ($1, 'x', $2, $3) RETURNING id`,
      [`repo-test-${++userCount}@example.com`, role, isAvailable],
    );
    return id;
  };
  const newProvider = (isAvailable = true) => newUser('PROVIDER', isAvailable);
  const newRequest = () =>
    requests.create({ customerId, pickup: new Coordinates(30.04, 31.23), destination: new Coordinates(30.06, 31.25) });
  const state = async (id: string) => {
    const request = await requests.findById(id);
    return { status: request!.status, providerId: request!.providerId };
  };
  const times = <T>(n: number, fn: () => Promise<T>) => Promise.all(Array.from({ length: n }, fn));

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true }), CqrsModule.forRoot(), DatabaseModule, RequestsModule],
    }).compile();
    db = moduleRef.get(DataSource);
    requests = moduleRef.get(REQUEST_REPOSITORY);
    await db.query('TRUNCATE service_requests, users CASCADE');
    customerId = await newUser('CUSTOMER');
  });
  afterAll(() => moduleRef.close());

  it('creates a pending, unassigned request and reads it back', async () => {
    const created = await newRequest();

    expect(created).toMatchObject({ customerId, providerId: null, status: RequestStatus.PENDING });
    expect(created.pickup).toEqual(new Coordinates(30.04, 31.23));
    expect(await requests.findById(created.id)).toEqual(created);
  });

  describe('assignIfPending', () => {
    it('assigns a pending request to an available provider', async () => {
      const [{ id }, providerId] = [await newRequest(), await newProvider()];

      await requests.assignIfPending(id, providerId);

      expect(await state(id)).toEqual({ status: RequestStatus.ACCEPTED, providerId });
    });

    // Deterministic: the interleaving is forced with a held row lock, not left to timing.
    it('waits for an accept that is still in flight and changes nothing once it commits', async () => {
      const { id } = await newRequest();
      const [winner, loser] = [await newProvider(), await newProvider()];
      const inFlight = await holdInFlightAccept(db, id, winner);

      const attempt = requests.assignIfPending(id, loser);
      await waitUntilBlocked(db);
      await inFlight.commit();
      await attempt;

      // A read-then-write would have seen PENDING before the commit and overwritten the winner.
      expect(await state(id)).toEqual({ status: RequestStatus.ACCEPTED, providerId: winner });
    });

    it('waits for an accept that is still in flight and takes the request if it rolls back', async () => {
      const { id } = await newRequest();
      const [abandoned, waiting] = [await newProvider(), await newProvider()];
      const inFlight = await holdInFlightAccept(db, id, abandoned);

      const attempt = requests.assignIfPending(id, waiting);
      await waitUntilBlocked(db);
      await inFlight.rollback();
      await attempt;

      expect(await state(id)).toEqual({ status: RequestStatus.ACCEPTED, providerId: waiting });
    });

    it('lets exactly one of ten simultaneous providers take a request', async () => {
      const { id } = await newRequest();
      const providers = await times(10, () => newProvider());

      // Every call resolves: losing the race is not an error, it just changes nothing.
      await Promise.all(providers.map((providerId) => requests.assignIfPending(id, providerId)));

      const { status, providerId } = await state(id);
      expect(status).toBe(RequestStatus.ACCEPTED);
      expect(providers).toContain(providerId);
      const [{ count }] = await db.query(
        `SELECT count(*)::int AS count FROM service_requests WHERE provider_id = ANY($1)`,
        [providers],
      );
      expect(count).toBe(1);
    });

    it('lets a provider take only one of five requests accepted simultaneously', async () => {
      const providerId = await newProvider();
      const created = await times(5, newRequest);

      const results = await Promise.allSettled(created.map((r) => requests.assignIfPending(r.id, providerId)));

      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(rejected).toHaveLength(4);
      rejected.forEach((r) => expect(r.reason).toBeInstanceOf(ProviderAlreadyHasActiveRequestError));
      const states = await Promise.all(created.map((r) => state(r.id)));
      expect(states.filter((s) => s.status === RequestStatus.ACCEPTED)).toEqual([
        { status: RequestStatus.ACCEPTED, providerId },
      ]);
    });

    it('changes nothing when the same provider accepts again', async () => {
      const [{ id }, providerId] = [await newRequest(), await newProvider()];
      await requests.assignIfPending(id, providerId);
      const first = await requests.findById(id);

      await times(5, () => requests.assignIfPending(id, providerId));

      expect(await requests.findById(id)).toEqual(first);
    });

    it('changes nothing for an unavailable provider, an unknown provider or a request that is not pending', async () => {
      const pending = await newRequest();
      await requests.assignIfPending(pending.id, await newProvider(false));
      await requests.assignIfPending(pending.id, '00000000-0000-4000-8000-000000000000');
      expect(await state(pending.id)).toEqual({ status: RequestStatus.PENDING, providerId: null });

      const cancelled = await newRequest();
      await requests.transitionIfOwned(cancelled.id, { customerId }, CANCELLATION);
      await requests.assignIfPending(cancelled.id, await newProvider());
      expect(await state(cancelled.id)).toEqual({ status: RequestStatus.CANCELLED, providerId: null });
    });

    it('resolves quietly for a request that does not exist', async () => {
      const missing = '00000000-0000-4000-8000-000000000000';

      await expect(requests.assignIfPending(missing, await newProvider())).resolves.toBeUndefined();
      expect(await requests.findById(missing)).toBeNull();
    });
  });

  describe('transitionIfOwned', () => {
    it('applies a transition for the owner in the right status and reports the change', async () => {
      const [{ id }, providerId] = [await newRequest(), await newProvider()];
      await requests.assignIfPending(id, providerId);

      expect(await requests.transitionIfOwned(id, { providerId }, COMPLETION)).toBe(true);
      expect(await state(id)).toEqual({ status: RequestStatus.COMPLETED, providerId });
    });

    it('changes nothing for anyone who is not the owner', async () => {
      const [{ id }, providerId] = [await newRequest(), await newProvider()];
      const otherCustomer = await newUser('CUSTOMER');

      expect(await requests.transitionIfOwned(id, { customerId: otherCustomer }, CANCELLATION)).toBe(false);
      await requests.assignIfPending(id, providerId);
      expect(await requests.transitionIfOwned(id, { providerId: await newProvider() }, COMPLETION)).toBe(false);
      expect(await state(id)).toEqual({ status: RequestStatus.ACCEPTED, providerId });
    });

    it('changes nothing from the wrong status', async () => {
      const [{ id }, providerId] = [await newRequest(), await newProvider()];

      expect(await requests.transitionIfOwned(id, { providerId }, COMPLETION)).toBe(false);
      await requests.assignIfPending(id, providerId);
      expect(await requests.transitionIfOwned(id, { customerId }, CANCELLATION)).toBe(false);
      await requests.transitionIfOwned(id, { providerId }, COMPLETION);
      expect(await requests.transitionIfOwned(id, { providerId }, COMPLETION)).toBe(false);
      expect(await state(id)).toEqual({ status: RequestStatus.COMPLETED, providerId });
    });

    it('lets exactly one side win when a cancel races an accept', async () => {
      const races = await times(20, async () => ({ request: await newRequest(), providerId: await newProvider() }));

      const outcomes = await Promise.all(
        races.map(async ({ request, providerId }) => {
          const [cancelled] = await Promise.all([
            requests.transitionIfOwned(request.id, { customerId }, CANCELLATION),
            requests.assignIfPending(request.id, providerId),
          ]);
          return { cancelled, providerId, final: await state(request.id) };
        }),
      );

      for (const { cancelled, providerId, final } of outcomes) {
        expect(final).toEqual(
          cancelled
            ? { status: RequestStatus.CANCELLED, providerId: null }
            : { status: RequestStatus.ACCEPTED, providerId },
        );
      }
    });
  });
});
