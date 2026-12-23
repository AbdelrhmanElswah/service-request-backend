import { Inject } from '@nestjs/common';
import { Command, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { RequestNotFoundError } from '../../domain/request.errors';
import { REQUEST_REPOSITORY } from '../../domain/request.repository';
import type { RequestRepository } from '../../domain/request.repository';
import { CANCELLATION } from '../../domain/service-request';
import { RequestView, toRequestView } from '../request.view';

export class CancelRequestCommand extends Command<RequestView> {
  constructor(
    readonly requestId: string,
    readonly customerId: string,
  ) {
    super();
  }
}

@CommandHandler(CancelRequestCommand)
export class CancelRequestHandler implements ICommandHandler<CancelRequestCommand> {
  constructor(@Inject(REQUEST_REPOSITORY) private readonly requests: RequestRepository) {}

  async execute({ requestId, customerId }: CancelRequestCommand): Promise<RequestView> {
    // Ownership and current status are conditions of the write itself, not checks made before it.
    const changed = await this.requests.transitionIfOwned(requestId, { customerId }, CANCELLATION);

    const request = await this.requests.findById(requestId);
    if (!request || !request.isOwnedBy(customerId)) throw new RequestNotFoundError();
    request.assertTransitioned(changed, CANCELLATION);
    return toRequestView(request);
  }
}
