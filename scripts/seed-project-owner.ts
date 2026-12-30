import { createHash } from 'node:crypto';
import { CatalogStore } from '../apps/mock-backend/database.ts';
import { loadCatalogFixture } from '../apps/mock-backend/fixtures.ts';
import { required, requiredSecret } from '../packages/runtime/env.ts';

/**
 * Owner-run command for Milestone B: gives one real signed-in user a default demo project. Run it next to the backend
 * database with the verified issuer and subject in the environment. It prints only the project ID.
 */
const { env } = process;
const ownerIss = required(env, 'OWNER_ISSUER');
const ownerSub = required(env, 'OWNER_SUBJECT');
const id = `prj_${createHash('sha256')
  .update(JSON.stringify([ownerIss, ownerSub]))
  .digest('hex')
  .slice(0, 16)}`;

const store = new CatalogStore({
  path: required(env, 'DB_PATH'),
  cursorSecret: requiredSecret(env, 'CURSOR_SECRET'),
  products: loadCatalogFixture(),
});
store.addProject({ id, name: 'Demo project (synthetic)', isDefault: true, ownerIss, ownerSub });
store.close();
console.log(`Default project ready: ${id}`);
