import * as z from 'zod/v4';
import {
  CATEGORIES,
  CURRENCY,
  LIMIT_FIELDS,
  MATERIALS,
  SORTS,
  STOCK_STATES,
  limitShape,
  productIdSchema,
  productSchema,
  rejectConflictingLimits,
} from './catalog.ts';

export const RESULT_BUDGET_BYTES = {
  search_catalog: 12 * 1024,
  compare_items: 12 * 1024,
  save_to_project: 12 * 1024,
  get_product: 20 * 1024,
} as const;
export type ToolName = keyof typeof RESULT_BUDGET_BYTES;

const text = (max: number) => z.string().trim().min(1).max(max);

// ---- search_catalog

export const searchInputSchema = z
  .strictObject({
    query: text(100)
      .optional()
      .describe(
        'Optional keywords; every word must appear in the name, maker, material, finish, period or description.',
      ),
    category: z.enum(CATEGORIES).optional(),
    material: z.enum(MATERIALS).optional().describe('Primary material only; a walnut-coloured finish on oak is "oak".'),
    maker: text(80).optional().describe('Exact maker name, case-insensitive.'),
    period: text(80).optional().describe('Exact period label as shown in results, for example "1960s".'),
    country: text(80).optional().describe('Exact country name, case-insensitive.'),
    city: text(80).optional().describe('Exact city name, case-insensitive.'),
    ...limitShape,
    width_gte_mm: z.int().min(1).max(20_000).optional().describe('Inclusive minimum width in millimetres.'),
    price_gte_minor: z.int().min(0).max(1_000_000_000).optional().describe('Inclusive minimum price in USD cents.'),
    availability: z.enum(STOCK_STATES).optional().describe('Stock state. Omit it to include every state, even sold.'),
    sort: z.enum(SORTS).default('price_asc').describe('Order of results; ties are broken by product ID.'),
    limit: z.int().min(1).max(20).default(5).describe('Items per page, 1 to 20.'),
    cursor: z
      .string()
      .min(1)
      .max(1000)
      .optional()
      .describe('next_cursor from the previous page. Send it with the same filters and sort.'),
  })
  .superRefine((input, ctx) => {
    rejectConflictingLimits(input, ctx);
    for (const [min, strict, inclusive] of [
      ['width_gte_mm', 'width_lt_mm', 'width_lte_mm'],
      ['price_gte_minor', 'price_lt_minor', 'price_lte_minor'],
    ] as const) {
      const low = input[min];
      const below = input[strict];
      const upTo = input[inclusive];
      if (low !== undefined && ((below !== undefined && low >= below) || (upTo !== undefined && low > upTo))) {
        ctx.addIssue({ code: 'custom', path: [min], message: `${min} leaves an empty range with the upper limit.` });
      }
    }
  });
export type SearchInput = z.infer<typeof searchInputSchema>;

export const searchItemSchema = productSchema.pick({
  id: true,
  name: true,
  category: true,
  material: true,
  maker: true,
  period: true,
  width_mm: true,
  price_minor: true,
  currency: true,
  stock_state: true,
});
export type SearchItem = z.infer<typeof searchItemSchema>;

export const searchOutputSchema = z.strictObject({
  items: z.array(searchItemSchema).max(20),
  total_matches: z.int().min(0),
  applied_filters: z.record(z.string(), z.union([z.string(), z.number()])),
  sort: z.enum(SORTS),
  catalog_revision: z.string(),
  next_cursor: z.string().nullable(),
  suggestions: z
    .array(z.strictObject({ relax: z.array(z.string()).max(2), would_match: z.int().min(1) }))
    .max(5)
    .describe('Only for empty results: filters that would give matches if the user agreed to drop them.'),
  warnings: z.array(z.string().max(200)).max(3),
});
export type SearchOutput = z.infer<typeof searchOutputSchema>;

// ---- get_product

export const getProductInputSchema = z.strictObject({ product_id: productIdSchema });

export const getProductOutputSchema = z.strictObject({
  product: productSchema,
  saveable: z.boolean().describe('Whether save_to_project accepts this piece. Saving never buys or reserves it.'),
  units: z.strictObject({ dimensions: z.literal('mm'), price: z.literal('USD cents') }),
  price_basis: z.string(),
  image_note: z.string(),
  catalog_revision: z.string(),
});
export type GetProductOutput = z.infer<typeof getProductOutputSchema>;

// ---- save_to_project

export const projectIdSchema = z.string().regex(/^prj_[a-z0-9_]{3,40}$/);

export const saveInputSchema = z.strictObject({
  project_id: projectIdSchema
    .optional()
    .describe("Project to save into. Omit it to use the caller's default project; the result says which was used."),
  product_id: productIdSchema,
  quantity: z.int().min(1).max(10).describe('Quantity the project should end up with. It replaces, never adds.'),
  note: z.string().max(280).optional().describe('Short note. Omit it to keep the current note; "" clears it.'),
  idempotency_key: z
    .string()
    .regex(/^[A-Za-z0-9_-]{8,64}$/)
    .describe(
      'Generate one unique key for each intended save (for example a UUID). Reuse it unchanged when retrying that same ' +
        'save. Use a new key when the product, quantity or note changes.',
    ),
});
export type SaveInput = z.infer<typeof saveInputSchema>;

export const saveReceiptSchema = z.strictObject({
  project_id: projectIdSchema,
  project_revision: z.int().min(1),
  saved_line: z.strictObject({
    product_id: productIdSchema,
    name: z.string(),
    quantity: z.int().min(1).max(10),
    unit_price_minor: z.int().min(0),
    line_total_minor: z.int().min(0),
    note: z.string().max(280).nullable(),
  }),
  item_count: z.int().min(1).describe('Number of distinct products in the project.'),
  subtotal_minor: z.int().min(0).describe('Sum of all lines in USD cents.'),
  currency: z.literal(CURRENCY),
});
export type SaveReceipt = z.infer<typeof saveReceiptSchema>;

export const saveOutputSchema = saveReceiptSchema.extend({
  replayed: z.boolean().describe('True when this key was already processed and nothing changed now.'),
  used_default_project: z.boolean(),
  price_basis: z.string(),
  disclaimer: z.string(),
});
export type SaveOutput = z.infer<typeof saveOutputSchema>;

// ---- compare_items

export const compareInputSchema = z
  .strictObject({
    product_ids: z.array(productIdSchema).min(2).max(4).describe('2 to 4 distinct product IDs, in display order.'),
    ...limitShape,
  })
  .superRefine((input, ctx) => {
    rejectConflictingLimits(input, ctx);
    if (new Set(input.product_ids).size !== input.product_ids.length) {
      ctx.addIssue({ code: 'custom', path: ['product_ids'], message: 'Product IDs must be distinct.' });
    }
  });
export type CompareInput = z.infer<typeof compareInputSchema>;

const limitNames = LIMIT_FIELDS.map((limit) => limit.field);

export const compareOutputSchema = z.strictObject({
  items: z
    .array(
      productSchema
        .pick({
          id: true,
          name: true,
          category: true,
          material: true,
          finish: true,
          width_mm: true,
          depth_mm: true,
          height_mm: true,
          price_minor: true,
          currency: true,
          stock_state: true,
        })
        .extend({
          fits_all: z.boolean().nullable().describe('Null when no limits were given.'),
          checks: z.array(
            z.strictObject({
              constraint: z.enum(limitNames),
              limit: z.int(),
              actual: z.int(),
              ok: z.boolean(),
            }),
          ),
        }),
    )
    .min(2)
    .max(4),
  price_basis: z.string(),
  catalog_revision: z.string(),
});
export type CompareOutput = z.infer<typeof compareOutputSchema>;
