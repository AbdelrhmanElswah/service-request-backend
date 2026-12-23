import { Inject } from '@nestjs/common';
import { IQueryHandler, Query, QueryHandler } from '@nestjs/cqrs';
import { Page, PageRequest } from '../../../shared/application/pagination';
import { PROVIDER_AVAILABILITY_READER } from '../../../users';
import type { ProviderAvailabilityReader } from '../../../users';
import { REQUEST_READ_REPOSITORY } from '../request-read.repository';
import type { RequestReadRepository } from '../request-read.repository';
import { RequestView } from '../request.view';

export class GetProviderRequestsQuery extends Query<Page<RequestView>> {
  constructor(
    readonly providerId: string,
    readonly page: PageRequest,
  ) {
    super();
  }
}

@QueryHandler(GetProviderRequestsQuery)
export class GetProviderRequestsHandler implements IQueryHandler<GetProviderRequestsQuery> {
  constructor(
    @Inject(REQUEST_READ_REPOSITORY) private readonly requests: RequestReadRepository,
    @Inject(PROVIDER_AVAILABILITY_READER) private readonly availability: ProviderAvailabilityReader,
  ) {}

  async execute({ providerId, page }: GetProviderRequestsQuery): Promise<Page<RequestView>> {
    // Open requests are only offered to a provider who is currently available.
    const includePending = await this.availability.isProviderAvailable(providerId);
    return this.requests.listForProvider(providerId, { includePending }, page);
  }
}
