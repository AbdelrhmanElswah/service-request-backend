import { RequestStatus, ServiceRequest } from '../domain/service-request';

/** A service request as the API returns it. Commands and queries share this one shape. */
export interface RequestView {
  id: string;
  customerId: string;
  providerId: string | null;
  pickupLat: number;
  pickupLng: number;
  destinationLat: number;
  destinationLng: number;
  status: RequestStatus;
  createdAt: Date;
  updatedAt: Date;
}

export function toRequestView(request: ServiceRequest): RequestView {
  return {
    id: request.id,
    customerId: request.customerId,
    providerId: request.providerId,
    pickupLat: request.pickup.lat,
    pickupLng: request.pickup.lng,
    destinationLat: request.destination.lat,
    destinationLng: request.destination.lng,
    status: request.status,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
  };
}
