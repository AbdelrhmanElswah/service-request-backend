import { Role } from '../../shared/domain/actor';
import { Coordinates } from '../../shared/domain/coordinates';
import {
  InvalidStatusTransitionError,
  ProviderUnavailableError,
  RequestNoLongerAvailableError,
} from './request.errors';
import { CANCELLATION, COMPLETION, RequestStatus, ServiceRequest } from './service-request';

const { PENDING, ACCEPTED, COMPLETED, CANCELLED } = RequestStatus;

// Pure domain rules: no database, no framework.
describe('ServiceRequest', () => {
  const request = (status: RequestStatus, providerId: string | null = null) =>
    new ServiceRequest({
      id: 'request-1',
      customerId: 'customer-1',
      providerId,
      pickup: new Coordinates(30.04, 31.23),
      destination: new Coordinates(30.06, 31.25),
      status,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  const customer = (id: string) => ({ id, role: Role.CUSTOMER });
  const provider = (id: string) => ({ id, role: Role.PROVIDER });

  describe('lifecycle', () => {
    it('completes only from ACCEPTED and cancels only from PENDING', () => {
      expect(COMPLETION).toEqual({ from: ACCEPTED, to: COMPLETED });
      expect(CANCELLATION).toEqual({ from: PENDING, to: CANCELLED });
    });

    it('accepts a transition that changed the row', () => {
      expect(() => request(COMPLETED, 'provider-1').assertTransitioned(true, COMPLETION)).not.toThrow();
    });

    it('names the current status when a transition changed nothing', () => {
      expect(() => request(COMPLETED, 'provider-1').assertTransitioned(false, COMPLETION)).toThrow(
        new InvalidStatusTransitionError(COMPLETED, COMPLETED),
      );
      expect(() => request(ACCEPTED, 'provider-1').assertTransitioned(false, CANCELLATION)).toThrow(
        'Cannot move a request from ACCEPTED to CANCELLED',
      );
    });
  });

  describe('outcome of an accept attempt', () => {
    it('passes when the provider holds the request, whether just accepted or accepted earlier', () => {
      expect(() => request(ACCEPTED, 'provider-1').assertAcceptedBy('provider-1')).not.toThrow();
    });

    it('reports a request taken by another provider as no longer available', () => {
      expect(() => request(ACCEPTED, 'provider-2').assertAcceptedBy('provider-1')).toThrow(RequestNoLongerAvailableError);
    });

    it.each([
      [COMPLETED, 'provider-1'],
      [COMPLETED, 'provider-2'],
      [CANCELLED, null],
    ])('reports a %s request as no longer available', (status, holder) => {
      expect(() => request(status, holder).assertAcceptedBy('provider-1')).toThrow(RequestNoLongerAvailableError);
    });

    it('reports a still-pending request as the provider being unavailable', () => {
      expect(() => request(PENDING).assertAcceptedBy('provider-1')).toThrow(ProviderUnavailableError);
    });
  });

  describe('visibility', () => {
    it('shows a request to the customer who created it and to no other customer', () => {
      expect(request(PENDING).isVisibleTo(customer('customer-1'), false)).toBe(true);
      expect(request(PENDING).isVisibleTo(customer('customer-2'), false)).toBe(false);
    });

    it('shows an open request to a provider only while that provider is available', () => {
      expect(request(PENDING).isVisibleTo(provider('provider-1'), true)).toBe(true);
      expect(request(PENDING).isVisibleTo(provider('provider-1'), false)).toBe(false);
    });

    it('shows an assigned request to its provider, available or not, and to no other provider', () => {
      expect(request(ACCEPTED, 'provider-1').isVisibleTo(provider('provider-1'), false)).toBe(true);
      expect(request(COMPLETED, 'provider-1').isVisibleTo(provider('provider-1'), false)).toBe(true);
      expect(request(ACCEPTED, 'provider-1').isVisibleTo(provider('provider-2'), true)).toBe(false);
      expect(request(COMPLETED, 'provider-1').isVisibleTo(provider('provider-2'), true)).toBe(false);
    });

    it('never shows a cancelled request to a provider', () => {
      expect(request(CANCELLED).isVisibleTo(provider('provider-1'), true)).toBe(false);
    });

    it('does not treat a provider id that equals a customer id as ownership', () => {
      expect(request(PENDING).isVisibleTo(provider('customer-1'), false)).toBe(false);
    });
  });
});
