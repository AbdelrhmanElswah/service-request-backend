import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { CannotAcceptOwnRequestError, ProviderAlreadyHasActiveRequestError } from '../domain/request.errors';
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
      // One short transaction, two statements, always in this order: provider row, then request row.
      //
      // READ COMMITTED is named because the protocol depends on it: a statement that had to wait
      // for a lock continues with the row as the other transaction left it, instead of failing.
      await this.requests.manager.transaction('READ COMMITTED', async (tx) => {
        // 1. Lock the provider. Changing availability is an UPDATE of this same row, so it and
        //    this accept can only run one after the other: either the change is already
        //    committed and step 2 sees it, or it waits until this transaction ends. Two accepts
        //    by the same provider queue here as well.
        await tx.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [providerId]);

        // 2. The conditional write. Postgres row-locks the request, so concurrent accepts of it
        //    queue up; the loser re-checks "status = PENDING" after the winner commits and
        //    matches no row. The availability it reads cannot change any more: step 1 holds
        //    that row until commit.
        //
        // Intentional database-level exception, the only one in this module: both statements
        // touch users, a table owned by the Users module. Everywhere else Requests asks Users
        // through its public ProviderAvailabilityReader. Here the lock, the check and the
        // write have to share one transaction on one connection.
        await tx
          .getRepository(ServiceRequestOrmEntity)
          .createQueryBuilder()
          .update()
          .set({ status: ACCEPTED, providerId })
          .where('id = :id AND status = :pending', { id, pending: PENDING })
          .andWhere('EXISTS (SELECT 1 FROM users u WHERE u.id = :me AND u.is_available)', {
            me: providerId,
          })
          .execute();
      });
    } catch (err) {
      // The transaction has been rolled back by now, which also released the provider lock.
      // The database refused the assignment. Both rules live in the schema, not in a check
      // made here before the write.
      if (err instanceof QueryFailedError) {
        const { code, constraint } = err.driverError as { code?: string; constraint?: string };
        // 23505 = unique_violation on one_active_request_per_provider
        if (code === '23505') throw new ProviderAlreadyHasActiveRequestError();
        // 23514 = check_violation
        if (code === '23514' && constraint === 'provider_is_not_customer') throw new CannotAcceptOwnRequestError();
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
