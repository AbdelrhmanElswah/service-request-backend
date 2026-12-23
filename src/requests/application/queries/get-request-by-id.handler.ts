import { Inject } from '@nestjs/common';
import { IQueryHandler, Query, QueryHandler } from '@nestjs/cqrs';
import { Actor, Role } from '../../../shared/domain/actor';
import { RequestNotFoundError } from '../../domain/request.errors';
import { REQUEST_REPOSITORY } from '../../domain/request.repository';
import type { RequestRepository } from '../../domain/request.repository';
import { PROVIDER_AVAILABILITY_READER } from '../../../users';
import type { ProviderAvailabilityReader } from '../../../users';
import { RequestView, toRequestView } from '../request.view';

export class GetRequestByIdQuery extends Query<RequestView> {
  constructor(
    readonly requestId: string,
    readonly actor: Actor,
  ) {
    super();
  }
}

@QueryHandler(GetRequestByIdQuery)
export class GetRequestByIdHandler implements IQueryHandler<GetRequestByIdQuery> {
  constructor(
    @Inject(REQUEST_REPOSITORY) private readonly requests: RequestRepository,
    @Inject(PROVIDER_AVAILABILITY_READER) private readonly availability: ProviderAvailabilityReader,
  ) {}

  async execute({ requestId, actor }: GetRequestByIdQuery): Promise<RequestView> {
    const request = await this.requests.findById(requestId);
    const providerIsAvailable =
      actor.role === Role.PROVIDER && (await this.availability.isProviderAvailable(actor.id));
    // A request the actor may not see is reported exactly like one that does not exist.
    if (!request || !request.isVisibleTo(actor, providerIsAvailable)) throw new RequestNotFoundError();
    return toRequestView(request);
  }
}
