import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Coordinates } from '../../shared/domain/coordinates';
import { RequestStatus, ServiceRequest } from '../domain/service-request';

/**
 * Persistence model of the service_requests table. It never leaves the infrastructure layer.
 * Constraints and indexes live in the migration, which is the source of truth for the schema.
 */
@Entity('service_requests')
export class ServiceRequestOrmEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId!: string;

  @Column({ name: 'provider_id', type: 'uuid', nullable: true })
  providerId!: string | null;

  @Column({ name: 'pickup_lat', type: 'double precision' })
  pickupLat!: number;

  @Column({ name: 'pickup_lng', type: 'double precision' })
  pickupLng!: number;

  @Column({ name: 'destination_lat', type: 'double precision' })
  destinationLat!: number;

  @Column({ name: 'destination_lng', type: 'double precision' })
  destinationLng!: number;

  @Column({ type: 'enum', enum: RequestStatus, enumName: 'request_status' })
  status!: RequestStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz', precision: 3 })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz', precision: 3 })
  updatedAt!: Date;
}

export function toDomain(row: ServiceRequestOrmEntity): ServiceRequest {
  return new ServiceRequest({
    id: row.id,
    customerId: row.customerId,
    providerId: row.providerId,
    pickup: new Coordinates(row.pickupLat, row.pickupLng),
    destination: new Coordinates(row.destinationLat, row.destinationLng),
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
