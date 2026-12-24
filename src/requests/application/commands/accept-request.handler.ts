import { Inject } from '@nestjs/common';
import { Command, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { RequestNotFoundError } from '../../domain/request.errors';
import { REQUEST_REPOSITORY } from '../../domain/request.repository';
import type { RequestRepository } from '../../domain/request.repository';
import { RequestView, toRequestView } from '../request.view';

export class AcceptRequestCommand extends Command<RequestView> {
  constructor(
    readonly requestId: string,
    readonly providerId: string,
  ) {
    super();
  }
}

@CommandHandler(AcceptRequestCommand)
export class AcceptRequestHandler implements ICommandHandler<AcceptRequestCommand> {
  constructor(@Inject(REQUEST_REPOSITORY) private readonly requests: RequestRepository) {}

  async execute({ requestId, providerId }: AcceptRequestCommand): Promise<RequestView> {
    // The decision is made by the database in one short transaction. Nothing is checked here
    // first: any check made before it could be invalidated by a concurrent accept or by the
    // provider changing availability.
    await this.requests.assignIfPending(requestId, providerId);

    // Reading afterwards only explains the outcome to the caller; it decides nothing.
    const request = await this.requests.findById(requestId);
    if (!request) throw new RequestNotFoundError();
    request.assertAcceptedBy(providerId);
    return toRequestView(request);
  }
}
