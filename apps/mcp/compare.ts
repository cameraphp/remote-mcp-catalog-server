import { LIMIT_FIELDS, PRICE_BASIS } from '../../packages/contracts/catalog.ts';
import type { LookupOutput } from '../../packages/contracts/internal.ts';
import type { CompareInput, CompareOutput } from '../../packages/contracts/tools.ts';

export function compareProducts(input: CompareInput, found: LookupOutput): CompareOutput {
  return {
    items: found.products.map((product) => {
      const checks = LIMIT_FIELDS.flatMap(({ field, column, op }) => {
        const limit = input[field];
        if (limit === undefined) return [];
        const actual = product[column];
        return [{ constraint: field, limit, actual, ok: op === '<' ? actual < limit : actual <= limit }];
      });
      return {
        id: product.id,
        name: product.name,
        category: product.category,
        material: product.material,
        finish: product.finish,
        width_mm: product.width_mm,
        depth_mm: product.depth_mm,
        height_mm: product.height_mm,
        price_minor: product.price_minor,
        currency: product.currency,
        stock_state: product.stock_state,
        fits_all: checks.length > 0 ? checks.every((check) => check.ok) : null,
        checks,
      };
    }),
    price_basis: PRICE_BASIS,
    catalog_revision: found.catalog_revision,
  };
}
