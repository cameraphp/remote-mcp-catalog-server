import { flag, integer, required, requiredSecret } from '../../packages/runtime/env.ts';
import { createLogger } from '../../packages/runtime/log.ts';
import { failStartup, serve } from '../../packages/runtime/serve.ts';
import { createBackendApp } from './app.ts';
import { CatalogStore } from './database.ts';
import { loadCatalogFixture, loadProjectFixture } from './fixtures.ts';

const log = createLogger('mock-backend');
try {
  const { env } = process;
  const serviceCredential = requiredSecret(env, 'SERVICE_CREDENTIAL');
  const store = new CatalogStore({
    path: required(env, 'DB_PATH'),
    cursorSecret: requiredSecret(env, 'CURSOR_SECRET'),
    products: loadCatalogFixture(),
    // Fixture principals exist only for local_bearer demos and tests.
    seedProjects: flag(env, 'SEED_FIXTURE_PROJECTS', false) ? loadProjectFixture() : [],
  });
  serve(createBackendApp({ store, serviceCredential, log }), {
    host: env.HOST ?? '127.0.0.1',
    port: integer(env, 'PORT', 3001, 0, 65_535),
    log,
    onClose: () => store.close(),
  });
} catch (error) {
  failStartup(log, error);
}
