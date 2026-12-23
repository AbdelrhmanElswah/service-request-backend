import { decodeCursor, encodeCursor, toPage } from './pagination';

const encode = (text: string) => Buffer.from(text).toString('base64url');

describe('cursor', () => {
  const cursor = { createdAt: new Date('2026-12-23T12:51:26.357Z'), id: '05bf3c6f-2513-448e-bb17-d6765bb3a9da' };

  it('round-trips a position', () => {
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it('is opaque and URL-safe', () => {
    expect(encodeCursor(cursor)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each([
    ['an empty string', ''],
    ['characters outside base64url', 'abc$%^'],
    ['standard base64 with padding', Buffer.from(`${cursor.createdAt.toISOString()}|${cursor.id}`).toString('base64')],
    ['arbitrary text', encode('hello world')],
    ['a missing id', encode('2026-12-23T12:51:26.357Z')],
    ['an id that is not a UUID', encode('2026-12-23T12:51:26.357Z|42')],
    ['a timestamp that is not ISO', encode(`yesterday|${cursor.id}`)],
    ['a timestamp without milliseconds', encode(`2026-12-23T12:51:26Z|${cursor.id}`)],
    ['an impossible date', encode(`2026-02-30T00:00:00.000Z|${cursor.id}`)],
    ['an out-of-range month', encode(`2026-13-01T00:00:00.000Z|${cursor.id}`)],
    ['an extra field', encode(`2026-12-23T12:51:26.357Z|${cursor.id}|admin`)],
    ['SQL in the id position', encode(`2026-12-23T12:51:26.357Z|' OR 1=1 --`)],
    ['an oversized token', 'A'.repeat(129)],
  ])('rejects %s', (_case, token) => {
    expect(decodeCursor(token)).toBeNull();
  });
});

describe('toPage', () => {
  const row = (n: number) => ({ n, createdAt: new Date(2026, 0, n), id: `00000000-0000-4000-8000-00000000000${n}` });
  const page = (count: number, limit: number) =>
    toPage(Array.from({ length: count }, (_, i) => row(i + 1)), limit, (r) => r, (r) => r.n);

  it('drops the extra row and points the cursor at the last item returned', () => {
    const result = page(3, 2);

    expect(result).toMatchObject({ items: [1, 2], hasMore: true });
    expect(decodeCursor(result.nextCursor!)).toEqual({ createdAt: row(2).createdAt, id: row(2).id });
  });

  it('ends the list when the rows fit exactly', () => {
    expect(page(2, 2)).toEqual({ items: [1, 2], nextCursor: null, hasMore: false });
  });

  it('returns an empty last page for no rows', () => {
    expect(page(0, 2)).toEqual({ items: [], nextCursor: null, hasMore: false });
  });
});
