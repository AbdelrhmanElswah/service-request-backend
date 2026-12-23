import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  Max,
  Min,
  Validate,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import {
  decodeCursor,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  PageRequest,
} from '../application/pagination';

@ValidatorConstraint({ name: 'cursor' })
class IsCursor implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && decodeCursor(value) !== null;
  }

  defaultMessage(): string {
    return 'cursor must be a nextCursor value returned by a previous page';
  }
}

/** The ?limit=&cursor= query parameters of a paginated list. */
export class PaginationQueryDto {
  /** Page size, 1 to 100. */
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE })
  @IsOptional()
  // Plain digits only: Number() alone would also accept "1e2", "0x10" or " 5 ".
  @Transform(({ value }) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN))
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit: number = DEFAULT_PAGE_SIZE;

  /** The nextCursor of the previous page. Omit for the first page. */
  @IsOptional()
  @Validate(IsCursor)
  cursor?: string;

  toPageRequest(): PageRequest {
    return { limit: this.limit, after: this.cursor ? (decodeCursor(this.cursor) ?? undefined) : undefined };
  }
}
