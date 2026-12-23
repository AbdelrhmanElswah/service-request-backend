export enum Role {
  CUSTOMER = 'CUSTOMER',
  PROVIDER = 'PROVIDER',
}

/** The authenticated user on whose behalf a use case runs. */
export interface Actor {
  id: string;
  role: Role;
}
