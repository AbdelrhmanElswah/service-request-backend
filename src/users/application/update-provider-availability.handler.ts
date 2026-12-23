import { Inject } from '@nestjs/common';
import { Command, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { USER_REPOSITORY } from './user.repository';
import type { UserRepository } from './user.repository';

export interface ProviderAvailability {
  id: string;
  isAvailable: boolean;
}

export class UpdateProviderAvailabilityCommand extends Command<ProviderAvailability> {
  constructor(
    readonly providerId: string,
    readonly isAvailable: boolean,
  ) {
    super();
  }
}

@CommandHandler(UpdateProviderAvailabilityCommand)
export class UpdateProviderAvailabilityHandler
  implements ICommandHandler<UpdateProviderAvailabilityCommand>
{
  constructor(@Inject(USER_REPOSITORY) private readonly users: UserRepository) {}

  async execute(command: UpdateProviderAvailabilityCommand): Promise<ProviderAvailability> {
    await this.users.setProviderAvailability(command.providerId, command.isAvailable);
    return { id: command.providerId, isAvailable: command.isAvailable };
  }
}
