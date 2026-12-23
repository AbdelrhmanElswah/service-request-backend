import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { BcryptPasswordHasher } from '../auth/infrastructure/bcrypt-password-hasher';
import { Role } from '../shared/domain/actor';
import { UserOrmEntity } from '../users/infrastructure/user.orm-entity';

// Test accounts only: registration is out of scope, so users are seeded.
export const SEED_PASSWORD = 'password123';

export async function seed(dataSource: DataSource): Promise<void> {
  const passwordHash = await new BcryptPasswordHasher().hash(SEED_PASSWORD);
  const user = (email: string, role: Role) => ({ email, role, passwordHash });
  await dataSource.getRepository(UserOrmEntity).upsert(
    [
      user('customer1@example.com', Role.CUSTOMER),
      user('customer2@example.com', Role.CUSTOMER),
      user('provider1@example.com', Role.PROVIDER),
      user('provider2@example.com', Role.PROVIDER),
      user('provider3@example.com', Role.PROVIDER),
    ],
    ['email'],
  );
}

if (require.main === module) {
  void (async () => {
    const app = await NestFactory.createApplicationContext(AppModule);
    await seed(app.get(DataSource));
    await app.close();
    console.log('Seeded test accounts');
  })();
}
