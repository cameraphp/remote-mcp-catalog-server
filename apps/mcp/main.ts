import { createLogger } from '../../packages/runtime/log.ts';
import { failStartup, serve } from '../../packages/runtime/serve.ts';
import { createGatewayApp } from './app.ts';
import { createLocalBearerVerifier } from './auth/local-bearer.ts';
import { createOAuthResourceServer } from './auth/oauth.ts';
import { BackendClient } from './backend-client.ts';
import { loadConfig } from './config.ts';

const log = createLogger('mcp-gateway');
try {
  const config = loadConfig(process.env);
  const oauth = config.auth.mode === 'oauth' ? await createOAuthResourceServer(config.auth) : undefined;
  const verifier =
    config.auth.mode === 'local_bearer' ? createLocalBearerVerifier(config.auth.tokens) : oauth?.verifier;
  if (!verifier) throw new Error('no token verifier');
  const backend = new BackendClient({
    baseUrl: config.backendUrl,
    serviceCredential: config.serviceCredential,
    timeoutMs: config.backendTimeoutMs,
    log,
  });
  const { app, mcp } = createGatewayApp({ config, backend, verifier, oauth, log });
  log('configured', { deployment: config.deployment, auth_mode: config.auth.mode });
  serve(app, { host: config.host, port: config.port, log, onClose: () => mcp.close() });
} catch (error) {
  failStartup(log, error);
}
