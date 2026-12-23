import { Coordinates } from './coordinates';

describe('Coordinates', () => {
  it('accepts the full valid range, edges included', () => {
    expect(new Coordinates(-90, -180)).toMatchObject({ lat: -90, lng: -180 });
    expect(new Coordinates(90, 180)).toMatchObject({ lat: 90, lng: 180 });
  });

  it.each([
    [90.1, 0],
    [-90.1, 0],
    [0, 180.1],
    [0, -180.1],
    [NaN, 0],
    [0, NaN],
  ])('rejects (%p, %p)', (lat, lng) => {
    expect(() => new Coordinates(lat, lng)).toThrow(RangeError);
  });
});
