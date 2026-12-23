import { IsNumber, Max, Min } from 'class-validator';

export class CreateRequestDto {
  @IsNumber()
  @Min(-90)
  @Max(90)
  pickupLat!: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  pickupLng!: number;

  @IsNumber()
  @Min(-90)
  @Max(90)
  destinationLat!: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  destinationLng!: number;
}
