/** A point on the Earth's surface in decimal degrees (WGS 84). */
export class Coordinates {
  constructor(
    readonly lat: number,
    readonly lng: number,
  ) {
    if (!(lat >= -90 && lat <= 90)) throw new RangeError(`Latitude out of range: ${lat}`);
    if (!(lng >= -180 && lng <= 180)) throw new RangeError(`Longitude out of range: ${lng}`);
  }
}
