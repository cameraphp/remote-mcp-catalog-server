import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import * as z from 'zod/v4';
import { DomainError } from '../../packages/contracts/errors.ts';

const payloadSchema = z.strictObject({
  v: z.literal(1),
  revision: z.string(),
  filters: z.string(),
  key: z.union([z.string(), z.number()]),
  id: z.string(),
});

export interface CursorScope {
  revision: string;
  /** Hash of the filters and the sort this cursor belongs to. */
  filters: string;
}

export interface CursorPosition {
  key: string | number;
  id: string;
}

export function hashFilters(filters: Record<string, unknown>, sort: string): string {
  const ordered = Object.entries(filters).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash('sha256')
    .update(JSON.stringify([ordered, sort]))
    .digest('base64url')
    .slice(0, 22);
}

const sign = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest();

export function encodeCursor(secret: string, scope: CursorScope, position: CursorPosition): string {
  const body = Buffer.from(JSON.stringify({ v: 1, ...scope, ...position })).toString('base64url');
  return `${body}.${sign(secret, body).toString('base64url')}`;
}

export function decodeCursor(secret: string, scope: CursorScope, cursor: string): CursorPosition {
  const invalid = (message: string) =>
    new DomainError('INVALID_CURSOR', message, 'Start the search again without a cursor.');

  const [body, signature, extra] = cursor.split('.');
  if (!body || !signature || extra !== undefined) throw invalid('The cursor is not valid.');
  const expected = sign(secret, body);
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    throw invalid('The cursor is not valid.');

  const payload = payloadSchema.parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
  if (payload.revision !== scope.revision) throw invalid('The catalog changed since this cursor was issued.');
  if (payload.filters !== scope.filters) throw invalid('This cursor belongs to a search with other filters or sort.');
  return { key: payload.key, id: payload.id };
}
