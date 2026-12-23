import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, QueryFailedError, Repository } from 'typeorm';
import type { AuthUser } from '../auth/decorators';
import { Role, User } from '../users/user.entity';
import { CreateRequestDto } from './create-request.dto';
import { RequestStatus, ServiceRequest } from './service-request.entity';

const { PENDING, ACCEPTED, COMPLETED, CANCELLED } = RequestStatus;

@Injectable()
export class RequestsService {
  constructor(
    @InjectRepository(ServiceRequest) private readonly requests: Repository<ServiceRequest>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  create(customerId: string, dto: CreateRequestDto): Promise<ServiceRequest> {
    return this.requests.save(
      this.requests.create({ ...dto, customerId, providerId: null, status: PENDING }),
    );
  }

  /** Customers see their own requests. Providers see their assignments, plus open requests while available. */
  async list(user: AuthUser): Promise<ServiceRequest[]> {
    let where: FindOptionsWhere<ServiceRequest>[];
    if (user.role === Role.CUSTOMER) {
      where = [{ customerId: user.sub }];
    } else {
      where = [{ providerId: user.sub }];
      const provider = await this.users.findOneBy({ id: user.sub });
      if (provider?.isAvailable) where.push({ status: PENDING });
    }
    // shortcut: fixed cap instead of pagination, add limit/offset once lists outgrow 100 rows
    return this.requests.find({ where, order: { createdAt: 'DESC' }, take: 100 });
  }

  async accept(id: string, providerId: string): Promise<ServiceRequest> {
    try {
      // One atomic statement. Postgres row-locks the request, so concurrent accepts queue up;
      // the loser re-checks "status = PENDING" after the winner commits and matches no row.
      await this.requests
        .createQueryBuilder()
        .update()
        .set({ status: ACCEPTED, providerId })
        .where('id = :id AND status = :pending', { id, pending: PENDING })
        .andWhere('EXISTS (SELECT 1 FROM users u WHERE u.id = :me AND u.is_available)', {
          me: providerId,
        })
        .execute();
    } catch (err) {
      // 23505 = unique_violation on one_active_request_per_provider
      if (err instanceof QueryFailedError && (err.driverError as { code?: string }).code === '23505') {
        throw new ConflictException('You already have an active request');
      }
      throw err;
    }

    const request = await this.requests.findOneBy({ id });
    if (!request) throw new NotFoundException('Request not found');
    // True after a fresh accept and after a retry of one, which makes accept idempotent.
    if (request.status === ACCEPTED && request.providerId === providerId) return request;
    if (request.status !== PENDING) throw new ConflictException('Request is no longer available');
    throw new ForbiddenException('Set yourself as available before accepting requests');
  }

  complete(id: string, providerId: string): Promise<ServiceRequest> {
    return this.transition(id, { providerId }, ACCEPTED, COMPLETED);
  }

  cancel(id: string, customerId: string): Promise<ServiceRequest> {
    return this.transition(id, { customerId }, PENDING, CANCELLED);
  }

  /** Moves a request the caller owns from one status to another, atomically. */
  private async transition(
    id: string,
    owner: { customerId: string } | { providerId: string },
    from: RequestStatus,
    to: RequestStatus,
  ): Promise<ServiceRequest> {
    // Ownership and current status are part of the WHERE, so the check and the write cannot be split by a race.
    const { affected } = await this.requests.update({ id, status: from, ...owner }, { status: to });
    const request = await this.requests.findOneBy({ id, ...owner });
    // Someone else's request looks the same as a missing one, so ids cannot be probed.
    if (!request) throw new NotFoundException('Request not found');
    if (!affected) throw new ConflictException(`Cannot move a request from ${request.status} to ${to}`);
    return request;
  }
}
