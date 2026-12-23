import { Inject } from '@nestjs/common';
import { Command, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { Coordinates } from '../../../shared/domain/coordinates';
import { REQUEST_REPOSITORY } from '../../domain/request.repository';
import type { RequestRepository } from '../../domain/request.repository';
import { RequestView, toRequestView } from '../request.view';

export class CreateRequestCommand extends Command<RequestView> {
  constructor(
    readonly customerId: string,
    readonly pickup: Coordinates,
    readonly destination: Coordinates,
  ) {
    super();
  }
}

@CommandHandler(CreateRequestCommand)
export class CreateRequestHandler implements ICommandHandler<CreateRequestCommand> {
  constructor(@Inject(REQUEST_REPOSITORY) private readonly requests: RequestRepository) {}

  async execute({ customerId, pickup, destination }: CreateRequestCommand): Promise<RequestView> {
    return toRequestView(await this.requests.create({ customerId, pickup, destination }));
  }
}
