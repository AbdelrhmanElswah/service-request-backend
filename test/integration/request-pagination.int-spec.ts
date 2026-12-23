import { ConfigModule } from '@nestjs/config';
import { CqrsModule } from '@nestjs/cqrs';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { DatabaseModule } from '../../src/database/database.module';
import { REQUEST_READ_REPOSITORY, RequestReadRepository } from '../../src/requests/application/request-read.repository';
import { RequestsModule } from '../../src/requests/requests.module';

/**
 * The pagination migration and the query plans of the list queries, against real PostgreSQL.
 * The plans are taken from the SQL the repository actually sends, not from a copy of it.
 */
describe('request list queries and their indexes', () => {
  let moduleRef: TestingModule;
  let db: DataSource;
  let requests: RequestReadRepository;
  let customerId: string;
  let providerId: string;
  const after = { createdAt: new Date('2030-01-01T00:00:00.000Z'), id: '00000000-0000-4000-8000-000000000000' };

  /** Runs a repository call and returns the plan PostgreSQL chooses for the SELECT it sent. */
  const planOf = async (call: () => Promise<unknown>): Promise<string> => {
    const sent: { query: string; parameters?: unknown[] }[] = [];
    const silent = () => undefined;
    db.setOptions({
      logging: ['query'],
      logger: {
        logQuery: (query: string, parameters?: unknown[]) => sent.push({ query, parameters }),
        logQueryError: silent, logQuerySlow: silent, logSchemaBuild: silent, logMigration: silent, log: silent,
      } as never,
    });
    await call();
    db.setOptions({ logging: false });
    const select = sent.find(({ query }) => query.startsWith('SELECT'))!;

    const runner = db.createQueryRunner();
    try {
      await runner.connect();
      // The test tables are tiny, so a sequential scan is always cheapest. Ruling it out
      // shows which index the query can use and whether that index already delivers the order.
      await runner.query('SET enable_seqscan = off');
      await runner.query('SET enable_bitmapscan = off');
      const lines: { 'QUERY PLAN': string }[] = await runner.query(`EXPLAIN ${select.query}`, select.parameters);
      return lines.map((line) => line['QUERY PLAN']).join('\n');
    } finally {
      await runner.query('RESET enable_seqscan');
      await runner.query('RESET enable_bitmapscan');
      await runner.release();
    }
  };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true }), CqrsModule.forRoot(), DatabaseModule, RequestsModule],
    }).compile();
    db = moduleRef.get(DataSource);
    requests = moduleRef.get(REQUEST_READ_REPOSITORY);
    await db.query('TRUNCATE service_requests, users CASCADE');
    const user = async (role: string) =>
      (await db.query(`INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', $2) RETURNING id`, [`plan-${role}@example.com`, role]))[0].id;
    customerId = await user('CUSTOMER');
    providerId = await user('PROVIDER');
  });
  afterAll(() => moduleRef.close());

  it('has the pagination indexes and no longer the ones they replace', async () => {
    const rows: { indexname: string }[] = await db.query(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'service_requests' ORDER BY indexname`,
    );

    expect(rows.map((r) => r.indexname)).toEqual([
      'one_active_request_per_provider',
      'service_requests_customer_page_idx',
      'service_requests_pending_page_idx',
      'service_requests_pkey',
      'service_requests_provider_page_idx',
    ]);
  });

  it('stores both timestamps with the same type, precision and default', async () => {
    const columns = await db.query(
      `SELECT column_name, data_type, datetime_precision, column_default, is_nullable FROM information_schema.columns
       WHERE table_name = 'service_requests' AND column_name IN ('created_at', 'updated_at') ORDER BY column_name`,
    );
    const timestamp = { data_type: 'timestamp with time zone', datetime_precision: 3, column_default: 'now()', is_nullable: 'NO' };

    expect(columns).toEqual([
      { column_name: 'created_at', ...timestamp },
      { column_name: 'updated_at', ...timestamp },
    ]);
  });

  it('left the assignment constraints exactly as they were', async () => {
    const [index] = await db.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'one_active_request_per_provider'`);
    const [check] = await db.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'provider_matches_status'`,
    );

    expect(index.indexdef).toBe(
      `CREATE UNIQUE INDEX one_active_request_per_provider ON public.service_requests USING btree (provider_id) WHERE (status = 'ACCEPTED'::request_status)`,
    );
    expect(check.def).toBe(
      `CHECK (((provider_id IS NOT NULL) = (status = ANY (ARRAY['ACCEPTED'::request_status, 'COMPLETED'::request_status]))))`,
    );
  });

  it('reads a customer page in order straight from its index, cursor included', async () => {
    const plan = await planOf(() => requests.listForCustomer(customerId, { limit: 20, after }));

    expect(plan).toContain('Index Scan using service_requests_customer_page_idx');
    // The cursor is part of the index condition, so deep pages do not scan the rows before them.
    expect(plan).toMatch(/Index Cond: .*customer_id = .*ROW\(created_at, id\) < ROW\(/);
    expect(plan).not.toContain('Sort');
  });

  it('reads a provider\'s own assignments in order straight from its index', async () => {
    const plan = await planOf(() => requests.listForProvider(providerId, { includePending: false }, { limit: 20, after }));

    expect(plan).toContain('Index Scan using service_requests_provider_page_idx');
    expect(plan).toMatch(/Index Cond: .*provider_id = .*ROW\(created_at, id\) < ROW\(/);
    expect(plan).not.toContain('Sort');
  });
});
