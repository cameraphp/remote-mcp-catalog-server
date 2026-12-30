import { ConfigError, flag, integer, list, required, requiredSecret, type Env } from '../../packages/runtime/env.ts';
import { parseLocalTokens, type LocalToken } from './auth/local-bearer.ts';

export interface OAuthConfig {
  mode: 'oauth';
  /** Canonical public URL of the MCP endpoint, and the only accepted token audience. */
  resourceUrl: URL;
  /** Compared as an exact string, because some issuers include a trailing slash. */
  issuer: string;
  discoveryUrl: URL | undefined;
  algorithms: string[];
  requireAccessTokenType: boolean;
  allowLoopbackHttp: boolean;
}

export interface GatewayConfig {
  deployment: 'local' | 'public';
  host: string;
  port: number;
  backendUrl: URL;
  backendTimeoutMs: number;
  serviceCredential: string;
  allowedHosts: string[];
  allowedOrigins: string[];
  trustedProxyHops: number;
  rateLimits: { perIp: number; perPrincipal: number };
  auth: { mode: 'local_bearer'; tokens: LocalToken[] } | OAuthConfig;
}

const ASYMMETRIC_ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
];
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
/** Loopback names plus the service name used inside the private Compose network. */
const LOCAL_HOSTS = [...LOOPBACK_HOSTS, 'gateway'];

export const isLoopback = (url: URL) => LOOPBACK_HOSTS.includes(url.hostname);

/** Validates everything before the server listens. The strict public profile is the default. */
export function loadConfig(env: Env): GatewayConfig {
  const deployment = env.DEPLOYMENT?.trim() || 'public';
  if (deployment !== 'local' && deployment !== 'public')
    throw new ConfigError('DEPLOYMENT must be "local" or "public".');
  const mode = required(env, 'AUTH_MODE');
  if (mode !== 'local_bearer' && mode !== 'oauth')
    throw new ConfigError('AUTH_MODE must be "local_bearer" or "oauth".');
  if (mode === 'local_bearer' && deployment !== 'local') {
    throw new ConfigError('AUTH_MODE=local_bearer is allowed only with DEPLOYMENT=local.');
  }

  const host = env.HOST?.trim() || '127.0.0.1';
  const allowedHosts = list(env, 'ALLOWED_HOSTS');
  if (allowedHosts.length === 0) throw new ConfigError('ALLOWED_HOSTS must name at least one host.');
  if (allowedHosts.some((name) => !/^(\[[0-9a-f:]+\]|[a-z0-9.-]+)$/i.test(name))) {
    throw new ConfigError('ALLOWED_HOSTS takes plain host names without ports or wildcards.');
  }
  if (mode === 'local_bearer') {
    if (allowedHosts.some((name) => !LOCAL_HOSTS.includes(name))) {
      throw new ConfigError('AUTH_MODE=local_bearer allows only loopback names in ALLOWED_HOSTS.');
    }
    if (!LOOPBACK_HOSTS.includes(host) && !flag(env, 'LOCAL_CONTAINER_BIND', false)) {
      throw new ConfigError(
        'AUTH_MODE=local_bearer must listen on loopback. Set LOCAL_CONTAINER_BIND=true only inside a container whose ' +
          'port is published on 127.0.0.1.',
      );
    }
  }

  const allowedOrigins = list(env, 'ALLOWED_ORIGINS');
  for (const origin of allowedOrigins) {
    const url = URL.canParse(origin) ? new URL(origin) : undefined;
    const schemeOk = url?.protocol === 'https:' || (deployment === 'local' && url?.protocol === 'http:');
    if (!url || url.origin !== origin || !schemeOk) {
      throw new ConfigError('ALLOWED_ORIGINS takes exact origins such as https://app.example.com.');
    }
  }

  return {
    deployment,
    host,
    port: integer(env, 'PORT', 3000, 0, 65_535),
    backendUrl: httpUrl(env, 'BACKEND_URL'),
    backendTimeoutMs: integer(env, 'BACKEND_TIMEOUT_MS', 3000, 50, 10_000),
    serviceCredential: requiredSecret(env, 'SERVICE_CREDENTIAL'),
    allowedHosts,
    allowedOrigins,
    trustedProxyHops: integer(env, 'TRUSTED_PROXY_HOPS', 0, 0, 5),
    rateLimits: {
      perIp: integer(env, 'RATE_LIMIT_PER_IP', 300, 1, 100_000),
      perPrincipal: integer(env, 'RATE_LIMIT_PER_PRINCIPAL', 120, 1, 100_000),
    },
    auth:
      mode === 'local_bearer'
        ? { mode, tokens: parseLocalTokens(required(env, 'LOCAL_TOKENS')) }
        : loadOAuthConfig(env, deployment, allowedHosts),
  };
}

function loadOAuthConfig(env: Env, deployment: 'local' | 'public', allowedHosts: string[]): OAuthConfig {
  const allowLoopbackHttp = deployment === 'local';
  const resourceUrl = httpUrl(env, 'MCP_RESOURCE_URL');
  if (resourceUrl.pathname !== '/mcp' || resourceUrl.search || resourceUrl.hash || resourceUrl.username) {
    throw new ConfigError('MCP_RESOURCE_URL must be the exact endpoint URL, ending in /mcp.');
  }
  requireHttps(resourceUrl, 'MCP_RESOURCE_URL', allowLoopbackHttp);
  if (deployment === 'public') {
    if (isLoopback(resourceUrl)) throw new ConfigError('MCP_RESOURCE_URL must be a public host.');
    if (!allowedHosts.includes(resourceUrl.hostname)) {
      throw new ConfigError('ALLOWED_HOSTS must include the host of MCP_RESOURCE_URL.');
    }
  }

  requireHttps(httpUrl(env, 'OAUTH_ISSUER'), 'OAUTH_ISSUER', allowLoopbackHttp);
  const discoveryUrl = env.OAUTH_DISCOVERY_URL?.trim() ? httpUrl(env, 'OAUTH_DISCOVERY_URL') : undefined;
  if (discoveryUrl) requireHttps(discoveryUrl, 'OAUTH_DISCOVERY_URL', allowLoopbackHttp);

  const algorithms = list(env, 'OAUTH_ALGORITHMS');
  if (algorithms.length === 0 || algorithms.some((name) => !ASYMMETRIC_ALGORITHMS.includes(name))) {
    throw new ConfigError(`OAUTH_ALGORITHMS must list one or more of ${ASYMMETRIC_ALGORITHMS.join(', ')}.`);
  }
  return {
    mode: 'oauth',
    resourceUrl,
    issuer: required(env, 'OAUTH_ISSUER'),
    discoveryUrl,
    algorithms,
    requireAccessTokenType: flag(env, 'OAUTH_REQUIRE_AT_JWT', true),
    allowLoopbackHttp,
  };
}

function httpUrl(env: Env, name: string): URL {
  const value = required(env, name);
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') throw new ConfigError(`${name} must be an http(s) URL.`);
  return url;
}

export function requireHttps(url: URL, name: string, allowLoopbackHttp: boolean): void {
  if (url.protocol === 'https:' || (allowLoopbackHttp && isLoopback(url))) return;
  throw new ConfigError(`${name} must use https.`);
}
