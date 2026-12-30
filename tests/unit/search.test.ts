import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DomainError } from '../../packages/contracts/errors.ts';
import { searchInputSchema } from '../../packages/contracts/tools.ts';
import { openStore, search } from '../support/store.ts';

const isCode = (code: string) => (error: unknown) => error instanceof DomainError && error.code === code;

const motivating = {
  category: 'sideboard',
  material: 'walnut',
  width_lt_mm: 1800,
  price_lt_minor: 400000,
  currency: 'USD',
  availability: 'in_stock',
  limit: 5,
} as const;

test('R-SRCH-1/2 the motivating query excludes equal limits, other materials and other stock states', (t) => {
  const result = openStore(t).search(search(motivating));
  // 003 is exactly 1800 mm, 004 costs exactly 400000, 005 is oak with a walnut stain, 006 is sold, 007 made to order.
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['prd_sb_001', 'prd_sb_002'],
  );
  assert.equal(result.total_matches, 2);
  assert.equal(result.next_cursor, null);
});

test('R-SRCH-1 inclusive limits have their own names and include equality', (t) => {
  const store = openStore(t);
  const ids = store
    .search(
      search({ category: 'sideboard', material: 'walnut', width_lte_mm: 1800, price_lte_minor: 400000, limit: 20 }),
    )
    .items.map((item) => item.id);
  assert.ok(ids.includes('prd_sb_003'));
  assert.ok(ids.includes('prd_sb_004'));
});

test('R-SRCH-3 no match is a success with suggestions and without relaxed results', (t) => {
  const result = openStore(t).search(search({ ...motivating, price_lt_minor: 100000 }));
  assert.deepEqual(result.items, []);
  assert.equal(result.total_matches, 0);
  assert.deepEqual(result.suggestions, [{ relax: ['price_lt_minor'], would_match: 3 }]);
});

test('R-SRCH-4 keyword, maker, place and minimum filters combine; wildcards are literal', (t) => {
  const store = openStore(t);
  const ids = (input: Parameters<typeof search>[0]) => store.search(search(input)).items.map((item) => item.id);
  assert.deepEqual(ids({ query: 'STACKABLE beech' }), ['prd_ch_002']);
  assert.deepEqual(ids({ maker: 'casa tilde', country: 'portugal', city: 'LISBON' }), ['prd_so_005']);
  assert.deepEqual(ids({ category: 'sofa', width_gte_mm: 2200, price_gte_minor: 400000 }), ['prd_so_005']);
  assert.deepEqual(ids({ query: '%' }), []);
  assert.deepEqual(ids({ query: "'; DROP TABLE products; --" }), []);
  assert.equal(store.search(search({})).total_matches, 30);
});

test('R-SRCH-4 invalid input is rejected by the schema', () => {
  const invalid: unknown[] = [
    { colour: 'red' },
    { width_lt_mm: 1800, width_lte_mm: 1800 },
    { price_gte_minor: 500, price_lt_minor: 500 },
    { width_gte_mm: 901, width_lte_mm: 900 },
    { currency: 'EUR', price_lt_minor: 100 },
    { limit: 21 },
    { limit: 0 },
    { width_lt_mm: 179.5 },
    { width_lt_mm: '1800' },
    { price_lt_minor: -1 },
    { query: 'x'.repeat(101) },
    { category: 'lamp' },
  ];
  for (const input of invalid) assert.equal(searchInputSchema.safeParse(input).success, false, JSON.stringify(input));
  assert.equal(searchInputSchema.safeParse({ width_gte_mm: 900, width_lte_mm: 900 }).success, true);
});

test('R-PAGE-2 every sort traverses the catalog without gaps or duplicates', (t) => {
  const store = openStore(t);
  for (const sort of ['price_asc', 'price_desc', 'width_asc', 'name_asc'] as const) {
    for (const limit of [1, 4, 7, 20]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = store.search(search({ sort, limit, ...(cursor ? { cursor } : {}) }));
        seen.push(...page.items.map((item) => item.id));
        cursor = page.next_cursor ?? undefined;
      } while (cursor);
      assert.equal(seen.length, 30, `${sort}/${limit}`);
      assert.equal(new Set(seen).size, 30, `${sort}/${limit}`);
    }
  }
});

test('R-PAGE-2 equal prices are ordered by product ID', (t) => {
  const tied = openStore(t)
    .search(search({ limit: 20 }))
    .items.filter((item) => item.price_minor === 58000);
  assert.deepEqual(
    tied.map((item) => item.id),
    ['prd_ch_006', 'prd_ch_007', 'prd_tb_006'],
  );
});

test('R-PAGE-1 cursors are bound to filters, sort, revision and signature', (t) => {
  const store = openStore(t, { cursorSecret: 'a'.repeat(32) });
  const cursor = store.search(search({ category: 'chair', limit: 2 })).next_cursor;
  assert.ok(cursor);

  assert.doesNotThrow(() => store.search(search({ category: 'chair', limit: 3, cursor })));
  const rejected = [
    { category: 'sofa', limit: 2, cursor },
    { category: 'chair', sort: 'price_desc', limit: 2, cursor },
    { category: 'chair', limit: 2, cursor: `${cursor.slice(0, -2)}zz` },
    { category: 'chair', limit: 2, cursor: `A${cursor.slice(1)}` },
    { category: 'chair', limit: 2, cursor: 'nonsense' },
  ] as const;
  for (const input of rejected) assert.throws(() => store.search(search(input)), isCode('INVALID_CURSOR'));

  const otherSecret = openStore(t, { cursorSecret: 'b'.repeat(32) });
  assert.throws(() => otherSecret.search(search({ category: 'chair', limit: 2, cursor })), isCode('INVALID_CURSOR'));
});

test('R-PAGE-1 a cursor from another catalog revision is rejected', async (t) => {
  const { loadCatalogFixture } = await import('../../apps/mock-backend/fixtures.ts');
  const products = loadCatalogFixture();
  const before = openStore(t, { cursorSecret: 'a'.repeat(32), products });
  const cursor = before.search(search({ limit: 2 })).next_cursor;
  assert.ok(cursor);
  const changed = products.map((product, i) =>
    i === 0 ? { ...product, price_minor: product.price_minor + 1 } : product,
  );
  const after = openStore(t, { cursorSecret: 'a'.repeat(32), products: changed });
  assert.throws(() => after.search(search({ limit: 2, cursor })), isCode('INVALID_CURSOR'));
});
