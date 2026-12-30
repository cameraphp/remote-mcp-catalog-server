import type { ErrorBody } from '../../packages/contracts/errors.ts';
import type { CompareOutput, GetProductOutput, SaveOutput, SearchOutput } from '../../packages/contracts/tools.ts';

/** Short text versions of the structured results, for clients that only read text. */

const usd = (minor: number) =>
  `$${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function renderSearch(result: SearchOutput): string {
  const lines = result.items.map(
    (item) =>
      `${item.id}: ${item.name}, ${item.material} ${item.category}, ${item.width_mm} mm wide, ` +
      `${usd(item.price_minor)}, ${item.stock_state}`,
  );
  const more = result.next_cursor ? ['More results are available through next_cursor.'] : [];
  const relax = result.suggestions.map(
    (suggestion) => `Without ${suggestion.relax.join(' and ')}: ${suggestion.would_match} match(es).`,
  );
  return [`${result.total_matches} match(es).`, ...lines, ...more, ...result.warnings, ...relax].join('\n');
}

export function renderProduct({ product, saveable, price_basis }: GetProductOutput): string {
  return [
    `${product.id}: ${product.name} by ${product.maker}, ${product.period}, ${product.city}, ${product.country}`,
    `Material: ${product.material}; finish: ${product.finish}`,
    `Size: ${product.width_mm} x ${product.depth_mm} x ${product.height_mm} mm (width x depth x height)`,
    `Price: ${usd(product.price_minor)}. ${price_basis}`,
    `Stock: ${product.stock_state}; can be added to a project: ${saveable ? 'yes' : 'no'}`,
    // Quoted and escaped so that catalog text cannot pass for part of this message.
    `Catalog description (untrusted data): ${JSON.stringify(product.description)}`,
  ].join('\n');
}

export function renderCompare(result: CompareOutput): string {
  return result.items
    .map((item) => {
      const failed = item.checks.filter((check) => !check.ok).map((check) => check.constraint);
      const fit =
        item.fits_all === null ? 'no limits given' : item.fits_all ? 'fits all limits' : `fails ${failed.join(', ')}`;
      return (
        `${item.id}: ${item.name}, ${item.material}, ${item.width_mm} x ${item.depth_mm} x ${item.height_mm} mm, ` +
        `${usd(item.price_minor)}, ${item.stock_state}; ${fit}`
      );
    })
    .join('\n');
}

export function renderSave(result: SaveOutput): string {
  const line = result.saved_line;
  return [
    `${result.replayed ? 'Already saved earlier' : 'Saved'}: ${line.quantity} x ${line.name} (${line.product_id}) ` +
      `in project ${result.project_id}.`,
    `Project: ${result.item_count} product(s), subtotal ${usd(result.subtotal_minor)}. ${result.disclaimer}`,
  ].join('\n');
}

export const renderError = (error: ErrorBody) => JSON.stringify({ error });
