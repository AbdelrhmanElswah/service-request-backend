import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { seed, SEED_PASSWORD } from '../../src/database/seed';
import { Role } from '../../src/shared/domain/actor';
import { UserOrmEntity } from '../../src/users/infrastructure/user.orm-entity';

export interface TestApp {
  app: INestApplication;
  db: DataSource;
  api: () => ReturnType<typeof request>;
  /** Logs a seeded account in over HTTP and returns the raw response. */
  login: (email: string, password?: string) => request.Test;
  /** Access token of a seeded account. */
  tokenFor: (email: string) => Promise<string>;
  /** A brand-new provider, so a test does not depend on what earlier tests did to the seeded ones. */
  newProvider: (isAvailable?: boolean) => Promise<{ id: string; token: string }>;
  /** A brand-new customer with no requests. */
  newCustomer: () => Promise<{ id: string; token: string }>;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/**
 * Boots the whole application against TEST_DATABASE_URL with freshly seeded accounts.
 * Pass reset: false for a further instance next to one that is already running.
 */
export async function bootTestApp({ reset = true } = {}): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  // Listen once up front: supertest would otherwise try to start the server for every parallel request.
  await app.listen(0);
  const db = app.get(DataSource);
  if (reset) {
    await db.query('TRUNCATE service_requests, users CASCADE');
    await seed(db);
  }

  const api = () => request(app.getHttpServer());
  const login = (email: string, password = SEED_PASSWORD) =>
    api().post('/auth/login').send({ email, password });
  const tokenFor = async (email: string) => (await login(email).expect(200)).body.accessToken;

  let userCount = 0;
  const newUser = async (role: Role, isAvailable: boolean) => {
    const user = await db.getRepository(UserOrmEntity).save({
      email: `extra-user-${++userCount}@example.com`,
      passwordHash: 'not-a-real-hash',
      role,
      isAvailable,
    });
    // Signed directly to skip the bcrypt cost of a real login.
    const token = await app.get(JwtService).signAsync({ sub: user.id, role: user.role });
    return { id: user.id, token };
  };
  const newProvider = (isAvailable = true) => newUser(Role.PROVIDER, isAvailable);
  const newCustomer = () => newUser(Role.CUSTOMER, false);
  return { app, db, api, login, tokenFor, newProvider, newCustomer };
}
