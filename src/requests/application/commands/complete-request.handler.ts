import { Inject } from '@nestjs/common';
import { Command, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { RequestNotFoundError } from '../../domain/request.errors';
import { REQUEST_REPOSITORY } from '../../domain/request.repository';
import type { RequestRepository } from '../../domain/request.repository';
import { COMPLETION } from '../../domain/service-request';
import { RequestView, toRequestView } from '../request.view';

export class CompleteRequestCommand extends Command<RequestView> {
  constructor(
    readonly requestId: string,
    readonly providerId: string,
  ) {
    super();
  }
}

@CommandHandler(CompleteRequestCommand)
export class CompleteRequestHandler implements ICommandHandler<CompleteRequestCommand> {
  constructor(@Inject(REQUEST_REPOSITORY) private readonly requests: RequestRepository) {}

  async execute({ requestId, providerId }: CompleteRequestCommand): Promise<RequestView> {
    // Ownership and current status are conditions of the write itself, not checks made before it.
    const changed = await this.requests.transitionIfOwned(requestId, { providerId }, COMPLETION);

    const request = await this.requests.findById(requestId);
    if (!request || !request.isAssignedTo(providerId)) throw new RequestNotFoundError();
    request.assertTransitioned(changed, COMPLETION);
    return toRequestView(request);
  }
}
