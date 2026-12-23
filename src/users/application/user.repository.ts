import { Role } from '../../shared/domain/actor';

export interface UserCredentials {
  id: string;
  role: Role;
  passwordHash: string;
}

/** Persistence boundary of the Users module. */
export interface UserRepository {
  findCredentialsByEmail(email: string): Promise<UserCredentials | null>;
  setProviderAvailability(providerId: string, isAvailable: boolean): Promise<void>;
  isProviderAvailable(providerId: string): Promise<boolean>;
}
export const USER_REPOSITORY = Symbol('UserRepository');

// The read-only slices of the repository that other modules may use. Exported through index.ts.

/** For Auth: looking a user up to check a password. */
export type UserCredentialsReader = Pick<UserRepository, 'findCredentialsByEmail'>;
export const USER_CREDENTIALS_READER = Symbol('UserCredentialsReader');

/** For Requests: whether a provider is currently available, which decides what they may see. */
export type ProviderAvailabilityReader = Pick<UserRepository, 'isProviderAvailable'>;
export const PROVIDER_AVAILABILITY_READER = Symbol('ProviderAvailabilityReader');
