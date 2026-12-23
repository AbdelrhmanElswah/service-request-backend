import { Inject } from '@nestjs/common';
import { IQueryHandler, Query, QueryHandler } from '@nestjs/cqrs';
import { Page, PageRequest } from '../../../shared/application/pagination';
import { REQUEST_READ_REPOSITORY } from '../request-read.repository';
import type { RequestReadRepository } from '../request-read.repository';
import { RequestView } from '../request.view';

export class GetCustomerRequestsQuery extends Query<Page<RequestView>> {
  constructor(
    readonly customerId: string,
    readonly page: PageRequest,
  ) {
    super();
  }
}

@QueryHandler(GetCustomerRequestsQuery)
export class GetCustomerRequestsHandler implements IQueryHandler<GetCustomerRequestsQuery> {
  constructor(@Inject(REQUEST_READ_REPOSITORY) private readonly requests: RequestReadRepository) {}

  execute({ customerId, page }: GetCustomerRequestsQuery): Promise<Page<RequestView>> {
    return this.requests.listForCustomer(customerId, page);
  }
}
