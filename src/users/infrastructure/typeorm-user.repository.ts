import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Role } from '../../shared/domain/actor';
import type { UserCredentials, UserRepository } from '../application/user.repository';
import { UserOrmEntity } from './user.orm-entity';

@Injectable()
export class TypeOrmUserRepository implements UserRepository {
  constructor(
    @InjectRepository(UserOrmEntity) private readonly users: Repository<UserOrmEntity>,
  ) {}

  async findCredentialsByEmail(email: string): Promise<UserCredentials | null> {
    const user = await this.users.findOne({
      where: { email },
      select: { id: true, role: true, passwordHash: true },
    });
    return user && { id: user.id, role: user.role, passwordHash: user.passwordHash };
  }

  async setProviderAvailability(providerId: string, isAvailable: boolean): Promise<void> {
    await this.users.update(providerId, { isAvailable });
  }

  async isProviderAvailable(providerId: string): Promise<boolean> {
    const provider = await this.users.findOne({
      where: { id: providerId, role: Role.PROVIDER },
      select: { id: true, isAvailable: true },
    });
    return provider?.isAvailable === true;
  }
}
