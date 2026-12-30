import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { CatalogStore, type StoreOptions } from '../../apps/mock-backend/database.ts';
import { loadCatalogFixture, loadProjectFixture } from '../../apps/mock-backend/fixtures.ts';
import type { Principal } from '../../packages/contracts/internal.ts';
import { searchInputSchema, type SearchInput } from '../../packages/contracts/tools.ts';

export const LOCAL_ISSUER = 'urn:lab:local';
export const designerA: Principal = { iss: LOCAL_ISSUER, sub: 'designer-a', scopes: [] };
export const designerB: Principal = { iss: LOCAL_ISSUER, sub: 'designer-b', scopes: [] };

export function tempDbPath(t: TestContext): string {
  const dir = mkdtempSync(join(process.env.LAB_DATA_DIR ?? tmpdir(), 'mcp-lab-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'test.sqlite');
}

export function openStore(t: TestContext, options: Partial<StoreOptions> = {}): CatalogStore {
  const store = new CatalogStore({
    path: ':memory:',
    cursorSecret: randomBytes(32).toString('hex'),
    products: loadCatalogFixture(),
    seedProjects: loadProjectFixture(),
    ...options,
  });
  t.after(() => store.close());
  return store;
}

export const search = (input: Partial<SearchInput>): SearchInput => searchInputSchema.parse(input);
