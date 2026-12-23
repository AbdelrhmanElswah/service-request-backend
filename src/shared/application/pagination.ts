/** Keyset pagination over rows ordered by (createdAt DESC, id DESC). */

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/** The position of the last row of a page: the next page starts strictly after it. */
export interface Cursor {
  createdAt: Date;
  id: string;
}

export interface PageRequest {
  limit: number;
  after?: Cursor;
}

export interface Page<T> {
  items: T[];
  /** Pass as "cursor" to get the next page. Null on the last page. */
  nextCursor: string | null;
  hasMore: boolean;
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BASE64URL = /^[A-Za-z0-9_-]{1,128}$/;

export function encodeCursor({ createdAt, id }: Cursor): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`).toString('base64url');
}

/**
 * Returns null for anything that is not exactly what encodeCursor produces. A cursor comes
 * from the client, so it is treated as untrusted input: it only ever positions a query
 * inside the rows the caller is already allowed to see, and never widens that set.
 */
export function decodeCursor(token: string): Cursor | null {
  if (!BASE64URL.test(token)) return null;
  const [timestamp, id, ...rest] = Buffer.from(token, 'base64url').toString('utf8').split('|');
  if (rest.length > 0 || !TIMESTAMP.test(timestamp) || !UUID.test(id ?? '')) return null;
  const cursor = { createdAt: new Date(timestamp), id };
  if (Number.isNaN(cursor.createdAt.getTime())) return null;
  // Rejects impossible dates the Date parser would silently roll over, and non-canonical encodings.
  return encodeCursor(cursor) === token ? cursor : null;
}

/**
 * Builds a page from limit + 1 rows: the extra row only proves that another page exists.
 */
export function toPage<Row, Item>(
  rows: Row[],
  limit: number,
  cursorOf: (row: Row) => Cursor,
  toItem: (row: Row) => Item,
): Page<Item> {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  return {
    items: pageRows.map(toItem),
    nextCursor: hasMore ? encodeCursor(cursorOf(pageRows[pageRows.length - 1])) : null,
    hasMore,
  };
}
