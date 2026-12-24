import { Role } from '../../shared/domain/actor';

export interface UserCredentials {
  id: string;
  role: Role;
  passwordHash: string;
}

/** Persistence boundary of the Users module. */
export interface UserRepository {
  findCredentialsByEmail(email: string): Promise<UserCredentials | null>;
  /** The role stored for the user, or null when there is no such user. */
  findRoleById(id: string): Promise<Role | null>;
  setProviderAvailability(providerId: string, isAvailable: boolean): Promise<void>;
  isProviderAvailable(providerId: string): Promise<boolean>;
}
export const USER_REPOSITORY = Symbol('UserRepository');

// The read-only slices of the repository that other modules may use. Exported through index.ts.

/** For Auth: looking a user up to check a password. */
export type UserCredentialsReader = Pick<UserRepository, 'findCredentialsByEmail'>;
export const USER_CREDENTIALS_READER = Symbol('UserCredentialsReader');

/** For Auth: the role an account holds right now, to check what a token claims. */
export type UserRoleReader = Pick<UserRepository, 'findRoleById'>;
export const USER_ROLE_READER = Symbol('UserRoleReader');

/** For Requests: whether a provider is currently available, which decides what they may see. */
export type ProviderAvailabilityReader = Pick<UserRepository, 'isProviderAvailable'>;
export const PROVIDER_AVAILABILITY_READER = Symbol('ProviderAvailabilityReader');
