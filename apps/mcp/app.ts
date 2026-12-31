import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, type McpHttpHandler, type OAuthTokenVerifier } from '@modelcontextprotocol/server';
import express, { type Express } from 'express';
import { SCOPES } from '../../packages/contracts/internal.ts';
import { describeError, type Logger } from '../../packages/runtime/log.ts';
import type { OAuthResourceServer } from './auth/oauth.ts';
import type { BackendClient } from './backend-client.ts';
import type { GatewayConfig } from './config.ts';
import {
  allowHosts,
  allowOrigins,
  attachRequestId,
  authenticate,
  handleErrors,
  limitByIp,
  limitByPrincipal,
  requestLog,
} from './http.ts';
import { buildMcpServer } from './tools.ts';

export interface GatewayDependencies {
  config: GatewayConfig;
  backend: BackendClient;
  verifier: OAuthTokenVerifier;
  /** Present only in oauth mode. */
  oauth: OAuthResourceServer | undefined;
  log: Logger;
}

export function createGatewayApp(dependencies: GatewayDependencies): { app: Express; mcp: McpHttpHandler } {
  const { config, backend, verifier, oauth, log } = dependencies;
  const mcp = createMcpHandler(() => buildMcpServer({ backend, log }), {
    legacy: 'stateless',
    responseMode: 'json',
    onerror: (error) => log('mcp_error', { error: describeError(error) }),
  });
  const nodeHandler = toNodeHandler(mcp);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustedProxyHops);
  app.use(requestLog(log));
  app.use(allowHosts(config.allowedHosts));

  app.get('/healthz', (_req, res) => void res.json({ status: 'ok' }));
  app.use(limitByIp(config.rateLimits.perIp));
  app.get('/readyz', async (_req, res) => {
    const ready = await backend.isReady();
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable' });
  });

  if (oauth) {
    // Public discovery data, so any origin may read it. No credentials are involved.
    const paths = [new URL(oauth.metadataUrl).pathname, '/.well-known/oauth-protected-resource'];
    app.get(paths, (_req, res) => {
      res.set('Access-Control-Allow-Origin', '*').set('Cache-Control', 'public, max-age=300').json(oauth.metadata);
    });
  }

  app.all(
    '/mcp',
    allowOrigins(config.allowedOrigins),
    authenticate({
      verifier,
      requiredScopes: [SCOPES.catalogRead],
      signInScopes: [SCOPES.catalogRead, SCOPES.projectsWrite],
      log,
      ...(oauth ? { resourceMetadataUrl: oauth.metadataUrl, expectedResource: oauth.resourceUrl } : {}),
    }),
    attachRequestId,
    limitByPrincipal(config.rateLimits.perPrincipal),
    express.json({ limit: '64kb' }),
    (req, res) => void nodeHandler(req, res, req.body),
  );

  app.use((_req, res) => void res.status(404).json({ error: 'not_found' }));
  app.use(handleErrors(log));
  return { app, mcp };
}
