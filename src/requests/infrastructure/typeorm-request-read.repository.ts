import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { Page, PageRequest, toPage } from '../../shared/application/pagination';
import type { RequestReadRepository } from '../application/request-read.repository';
import { RequestView, toRequestView } from '../application/request.view';
import { RequestStatus } from '../domain/service-request';
import { ServiceRequestOrmEntity, toDomain } from './service-request.orm-entity';

type Scope = (query: SelectQueryBuilder<ServiceRequestOrmEntity>) => void;

@Injectable()
export class TypeOrmRequestReadRepository implements RequestReadRepository {
  constructor(
    @InjectRepository(ServiceRequestOrmEntity)
    private readonly requests: Repository<ServiceRequestOrmEntity>,
  ) {}

  listForCustomer(customerId: string, page: PageRequest): Promise<Page<RequestView>> {
    return this.page((query) => query.where('r.customerId = :customerId', { customerId }), page);
  }

  listForProvider(
    providerId: string,
    { includePending }: { includePending: boolean },
    page: PageRequest,
  ): Promise<Page<RequestView>> {
    // shortcut: with includePending the OR spans two indexes, so Postgres combines them and sorts
    // instead of reading one index in order; rewrite as a UNION ALL of the two ordered scans
    // once open requests number in the thousands.
    return this.page(
      (query) =>
        includePending
          ? query.where('(r.providerId = :providerId OR r.status = :pending)', {
              providerId,
              pending: RequestStatus.PENDING,
            })
          : query.where('r.providerId = :providerId', { providerId }),
      page,
    );
  }

  /**
   * Keyset pagination: the caller's scope first, then "strictly after the cursor" as a row
   * comparison on the sort key. Unlike OFFSET, a page costs the same however deep it is and
   * does not shift when rows are inserted while a client is paging.
   */
  private async page(scope: Scope, { limit, after }: PageRequest): Promise<Page<RequestView>> {
    const query = this.requests.createQueryBuilder('r');
    scope(query);
    if (after) {
      query.andWhere('(r.createdAt, r.id) < (:afterCreatedAt, :afterId)', {
        afterCreatedAt: after.createdAt,
        afterId: after.id,
      });
    }
    const rows = await query
      .orderBy('r.createdAt', 'DESC')
      .addOrderBy('r.id', 'DESC')
      .limit(limit + 1)
      .getMany();
    return toPage(rows, limit, (row) => row, (row) => toRequestView(toDomain(row)));
  }
}
