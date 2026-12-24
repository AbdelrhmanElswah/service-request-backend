import { randomUUID } from 'node:crypto';
import { Inject } from '@nestjs/common';
import { Command, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { UnauthorizedError } from '../../shared/domain/domain-error';
import { USER_CREDENTIALS_READER } from '../../users';
import type { UserCredentialsReader } from '../../users';
import { PASSWORD_HASHER, TOKEN_SERVICE } from './auth.ports';
import type { PasswordHasher, TokenService } from './auth.ports';

export interface LoginResult {
  accessToken: string;
}

export class LoginCommand extends Command<LoginResult> {
  constructor(
    readonly email: string,
    readonly password: string,
  ) {
    super();
  }
}

@CommandHandler(LoginCommand)
export class LoginHandler implements ICommandHandler<LoginCommand> {
  /** The hash of a password nobody knows, compared against when the email is unknown. */
  private readonly decoyHash: Promise<string>;

  constructor(
    @Inject(USER_CREDENTIALS_READER) private readonly users: UserCredentialsReader,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
  ) {
    this.decoyHash = hasher.hash(randomUUID());
  }

  async execute({ email, password }: LoginCommand): Promise<LoginResult> {
    const user = await this.users.findCredentialsByEmail(email);
    // A caller must not find out which emails exist: both failures give one error, and both
    // cost one hash comparison, so the response time does not tell them apart either.
    const matches = await this.hasher.verify(password, user?.passwordHash ?? (await this.decoyHash));
    if (!user || !matches) {
      throw new UnauthorizedError('Invalid credentials');
    }
    return { accessToken: await this.tokens.issue({ id: user.id, role: user.role }) };
  }
}
