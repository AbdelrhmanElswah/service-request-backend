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

  async findRoleById(id: string): Promise<Role | null> {
    // A primary-key read of one column pair. It runs on every authenticated request.
    const user = await this.users.findOne({ where: { id }, select: { id: true, role: true } });
    return user?.role ?? null;
  }

  async setProviderAvailability(providerId: string, isAvailable: boolean): Promise<void> {
    // One UPDATE is its own transaction and takes the row lock on this provider itself. Accepting
    // a request locks the same row first (SELECT ... FOR UPDATE), so the two are serialized: this
    // statement waits for an accept in flight, and an accept waits for this one. Every change of
    // availability has to stay a write to this row, or it would bypass that protocol.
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
