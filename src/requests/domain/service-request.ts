import { Actor, Role } from '../../shared/domain/actor';
import { Coordinates } from '../../shared/domain/coordinates';
import {
  InvalidStatusTransitionError,
  ProviderUnavailableError,
  RequestNoLongerAvailableError,
} from './request.errors';

export enum RequestStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

/**
 * The request lifecycle. Any move not listed here is illegal:
 *
 *   PENDING -> ACCEPTED -> COMPLETED
 *   PENDING -> CANCELLED
 *
 * Acceptance is not listed as a StatusTransition because it also assigns the provider;
 * it has its own atomic repository operation (RequestRepository.assignIfPending).
 */
export interface StatusTransition {
  readonly from: RequestStatus;
  readonly to: RequestStatus;
}
/** Only the assigned provider may complete. */
export const COMPLETION: StatusTransition = { from: RequestStatus.ACCEPTED, to: RequestStatus.COMPLETED };
/** Only the requesting customer may cancel. */
export const CANCELLATION: StatusTransition = { from: RequestStatus.PENDING, to: RequestStatus.CANCELLED };

export interface ServiceRequestProps {
  id: string;
  customerId: string;
  providerId: string | null;
  pickup: Coordinates;
  destination: Coordinates;
  status: RequestStatus;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A snapshot of a service request, plus the rules for reading it.
 *
 * State changes are never made by mutating this object and saving it: that would be a
 * read-then-write, which two concurrent callers could both pass. They are single conditional
 * statements in the repository. The methods below interpret the state found afterwards.
 */
export class ServiceRequest implements ServiceRequestProps {
  readonly id!: string;
  readonly customerId!: string;
  readonly providerId!: string | null;
  readonly pickup!: Coordinates;
  readonly destination!: Coordinates;
  readonly status!: RequestStatus;
  readonly createdAt!: Date;
  readonly updatedAt!: Date;

  constructor(props: ServiceRequestProps) {
    Object.assign(this, props);
  }

  isOwnedBy(customerId: string): boolean {
    return this.customerId === customerId;
  }

  isAssignedTo(providerId: string): boolean {
    return this.providerId === providerId;
  }

  /**
   * Customers see their own requests. Providers see the requests assigned to them and,
   * while they are available, every request that is still open.
   */
  isVisibleTo(actor: Actor, providerIsAvailable: boolean): boolean {
    if (actor.role === Role.CUSTOMER) return this.isOwnedBy(actor.id);
    return this.isAssignedTo(actor.id) || (this.status === RequestStatus.PENDING && providerIsAvailable);
  }

  /**
   * Called on the state read back after an atomic accept attempt. Passes when the provider
   * holds the request, which is true after a fresh accept and after a retry of one, making
   * accept idempotent. Otherwise it names the reason the attempt changed nothing.
   */
  assertAcceptedBy(providerId: string): void {
    if (this.status === RequestStatus.ACCEPTED && this.isAssignedTo(providerId)) return;
    if (this.status !== RequestStatus.PENDING) throw new RequestNoLongerAvailableError();
    // Still pending and the caller's attempt matched no row: the caller is not available.
    throw new ProviderUnavailableError();
  }

  /** Called on the state read back after an atomic transition attempt. */
  assertTransitioned(changed: boolean, transition: StatusTransition): void {
    if (!changed) throw new InvalidStatusTransitionError(this.status, transition.to);
  }
}
