import * as z from 'zod/v4';
import { CURRENCY, productIdSchema, productSchema } from './catalog.ts';
import { projectIdSchema, saveReceiptSchema } from './tools.ts';

/** Private gateway-to-backend API. Not reachable by MCP clients. */

export const SCOPES = {
  catalogRead: 'catalog:read',
  projectsRead: 'projects:read',
  projectsWrite: 'projects:write',
} as const;

export const PRINCIPAL_HEADER = 'x-lab-principal';
export const REQUEST_ID_HEADER = 'x-request-id';

export const principalSchema = z.strictObject({
  iss: z.string().min(1).max(300),
  sub: z.string().min(1).max(300),
  scopes: z.array(z.string().max(100)).max(20),
});
/** Identity asserted by the gateway after it verified the caller's token. */
export type Principal = z.infer<typeof principalSchema>;

export function encodePrincipal(principal: Principal): string {
  return Buffer.from(JSON.stringify(principalSchema.parse(principal)), 'utf8').toString('base64url');
}

export function decodePrincipal(header: string | undefined): Principal | undefined {
  if (!header || header.length > 6000) return undefined;
  try {
    return principalSchema.parse(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')));
  } catch {
    return undefined;
  }
}

export const lookupInputSchema = z.strictObject({ product_ids: z.array(productIdSchema).min(1).max(4) });
export const lookupOutputSchema = z.strictObject({
  products: z.array(productSchema).max(4),
  catalog_revision: z.string(),
});
export type LookupOutput = z.infer<typeof lookupOutputSchema>;

export const saveResponseSchema = z.strictObject({ receipt: saveReceiptSchema, replayed: z.boolean() });
export type SaveResponse = z.infer<typeof saveResponseSchema>;

export const projectViewSchema = z.strictObject({
  project_id: projectIdSchema,
  name: z.string(),
  is_default: z.boolean(),
  revision: z.int().min(0),
  lines: z.array(
    z.strictObject({
      product_id: productIdSchema,
      quantity: z.int(),
      unit_price_minor: z.int(),
      note: z.string().nullable(),
    }),
  ),
  subtotal_minor: z.int(),
  currency: z.literal(CURRENCY),
  audit_event_count: z.int(),
});
export type ProjectView = z.infer<typeof projectViewSchema>;
