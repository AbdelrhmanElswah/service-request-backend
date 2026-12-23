import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { ProviderAlreadyHasActiveRequestError } from '../domain/request.errors';
import type { NewServiceRequest, RequestOwner, RequestRepository } from '../domain/request.repository';
import { RequestStatus, ServiceRequest, StatusTransition } from '../domain/service-request';
import { ServiceRequestOrmEntity, toDomain } from './service-request.orm-entity';

const { PENDING, ACCEPTED } = RequestStatus;

@Injectable()
export class TypeOrmRequestRepository implements RequestRepository {
  constructor(
    @InjectRepository(ServiceRequestOrmEntity)
    private readonly requests: Repository<ServiceRequestOrmEntity>,
  ) {}

  async create({ customerId, pickup, destination }: NewServiceRequest): Promise<ServiceRequest> {
    const row = await this.requests.save(
      this.requests.create({
        pickupLat: pickup.lat,
        pickupLng: pickup.lng,
        destinationLat: destination.lat,
        destinationLng: destination.lng,
        customerId,
        providerId: null,
        status: PENDING,
      }),
    );
    return toDomain(row);
  }

  async findById(id: string): Promise<ServiceRequest | null> {
    const row = await this.requests.findOneBy({ id });
    return row && toDomain(row);
  }

  async assignIfPending(id: string, providerId: string): Promise<void> {
    try {
      // One atomic statement. Postgres row-locks the request, so concurrent accepts queue up;
      // the loser re-checks "status = PENDING" after the winner commits and matches no row.
      //
      // Intentional database-level exception, the only one in this module: the EXISTS clause
      // reads users.is_available, a column owned by the Users module. Everywhere else Requests
      // asks Users through its public ProviderAvailabilityReader. Here that would split the
      // check from the write, so a provider could switch to unavailable in between; the read
      // has to be part of this one statement for the accept to stay atomic.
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
        throw new ProviderAlreadyHasActiveRequestError();
      }
      throw err;
    }
  }

  async transitionIfOwned(id: string, owner: RequestOwner, { from, to }: StatusTransition): Promise<boolean> {
    // Ownership and current status are part of the WHERE, so the check and the write cannot be split by a race.
    const { affected } = await this.requests.update({ id, status: from, ...owner }, { status: to });
    return Boolean(affected);
  }
}
