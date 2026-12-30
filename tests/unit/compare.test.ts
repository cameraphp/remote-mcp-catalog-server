import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareProducts } from '../../apps/mcp/compare.ts';
import { compareInputSchema, compareOutputSchema } from '../../packages/contracts/tools.ts';
import { openStore } from '../support/store.ts';

test('R-CMP-1 keeps the requested order and reports every failed limit', (t) => {
  const product_ids = ['prd_sb_003', 'prd_sb_001', 'prd_sb_004'];
  const input = compareInputSchema.parse({ product_ids, width_lt_mm: 1800, price_lt_minor: 400000 });
  const result = compareOutputSchema.parse(compareProducts(input, openStore(t).lookup(product_ids)));
  assert.deepEqual(
    result.items.map((item) => [item.id, item.fits_all]),
    [
      ['prd_sb_003', false],
      ['prd_sb_001', true],
      ['prd_sb_004', false],
    ],
  );
  assert.deepEqual(result.items[0]?.checks, [
    { constraint: 'width_lt_mm', limit: 1800, actual: 1800, ok: false },
    { constraint: 'price_lt_minor', limit: 400000, actual: 345000, ok: true },
  ]);
});

test('R-CMP-1 without limits there is no fit verdict', (t) => {
  const product_ids = ['prd_ch_001', 'prd_ch_002'];
  const result = compareProducts(compareInputSchema.parse({ product_ids }), openStore(t).lookup(product_ids));
  assert.deepEqual(
    result.items.map((item) => [item.fits_all, item.checks]),
    [
      [null, []],
      [null, []],
    ],
  );
});

test('R-CMP-1 duplicate, malformed, too few and too many IDs are rejected', () => {
  for (const product_ids of [
    ['prd_ch_001', 'prd_ch_001'],
    ['prd_ch_001'],
    ['prd_ch_001', 'DROP TABLE'],
    ['prd_ch_001', 'prd_ch_002', 'prd_ch_003', 'prd_ch_004', 'prd_ch_005'],
  ]) {
    assert.equal(compareInputSchema.safeParse({ product_ids }).success, false);
  }
});
