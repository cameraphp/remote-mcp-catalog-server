import {
  buildOAuthProtectedResourceMetadata,
  getOAuthProtectedResourceMetadataUrl,
  OAuthError,
  OAuthErrorCode,
  type OAuthProtectedResourceMetadata,
  type OAuthTokenVerifier,
} from '@modelcontextprotocol/server';
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import * as z from 'zod/v4';
import { SCOPES } from '../../../packages/contracts/internal.ts';
import { ConfigError } from '../../../packages/runtime/env.ts';
import { requireHttps, type OAuthConfig } from '../config.ts';
import { identityExtra } from './caller.ts';

/** Resource-server side of OAuth only: an external authorization server signs users in and issues the tokens. */

const FETCH_TIMEOUT_MS = 5000;
const MAX_METADATA_CHARS = 256 * 1024;

const discoverySchema = z.looseObject({
  issuer: z.string(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  jwks_uri: z.url(),
  response_types_supported: z.array(z.string()),
  code_challenge_methods_supported: z.array(z.string()).default([]),
});
type Discovery = z.infer<typeof discoverySchema>;

export interface OAuthResourceServer {
  verifier: OAuthTokenVerifier;
  resourceUrl: URL;
  metadataUrl: string;
  metadata: OAuthProtectedResourceMetadata;
}

/** Reads the issuer's metadata once at startup and refuses issuers that MCP clients could not use safely. */
export async function createOAuthResourceServer(config: OAuthConfig): Promise<OAuthResourceServer> {
  const discovery = await discover(config);
  const keys = createRemoteJWKSet(new URL(discovery.jwks_uri), {
    timeoutDuration: FETCH_TIMEOUT_MS,
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
  });
  return {
    verifier: createJwtVerifier(config, keys),
    resourceUrl: config.resourceUrl,
    metadataUrl: getOAuthProtectedResourceMetadataUrl(config.resourceUrl),
    metadata: {
      ...buildOAuthProtectedResourceMetadata({
        oauthMetadata: discovery,
        resourceServerUrl: config.resourceUrl,
        // projects:read guards only the private backend endpoint, so clients are never told to request it.
        scopesSupported: [SCOPES.catalogRead, SCOPES.projectsWrite],
        resourceName: 'Synthetic furniture catalog (lab)',
      }),
      bearer_methods_supported: ['header'],
    },
  };
}

async function discover(config: OAuthConfig): Promise<Discovery> {
  const issuer = new URL(config.issuer);
  const path = issuer.pathname.replace(/\/$/, '');
  const candidates = config.discoveryUrl
    ? [config.discoveryUrl]
    : [
        new URL(`/.well-known/oauth-authorization-server${path}`, issuer),
        new URL(`${path}/.well-known/openid-configuration`, issuer),
      ];
  let document: unknown;
  for (const url of candidates) {
    document = await fetchJson(url);
    if (document !== undefined) break;
  }
  const parsed = discoverySchema.safeParse(document);
  if (!parsed.success) throw new ConfigError('The issuer does not publish usable authorization server metadata.');

  const discovery = parsed.data;
  if (discovery.issuer !== config.issuer) throw new ConfigError('The discovered issuer differs from OAUTH_ISSUER.');
  if (!discovery.code_challenge_methods_supported.includes('S256')) {
    throw new ConfigError('The issuer does not advertise PKCE with S256.');
  }
  if (!discovery.response_types_supported.includes('code')) {
    throw new ConfigError('The issuer does not support the authorization code flow.');
  }
  for (const name of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    requireHttps(new URL(discovery[name]), name, config.allowLoopbackHttp);
  }
  return discovery;
}

async function fetchJson(url: URL): Promise<unknown> {
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const text = await response.text();
    return text.length <= MAX_METADATA_CHARS ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

const ACCESS_TOKEN_TYPES = ['at+jwt', 'application/at+jwt'];
/** Claims that only appear in ID tokens. */
const ID_TOKEN_CLAIMS = ['nonce', 'at_hash', 'c_hash'];

export function createJwtVerifier(config: OAuthConfig, keys: JWTVerifyGetKey): OAuthTokenVerifier {
  const audience = config.resourceUrl.href;
  /** The caller always gets the same message; the reason code is for the gateway's log. */
  const invalid = (reason: string) =>
    Object.assign(new OAuthError(OAuthErrorCode.InvalidToken, 'The access token is not valid for this resource'), {
      cause: reason,
    });

  return {
    async verifyAccessToken(token) {
      let payload: JWTPayload;
      let type: string | undefined;
      try {
        const verified = await jwtVerify(token, keys, {
          issuer: config.issuer,
          audience,
          algorithms: config.algorithms,
          requiredClaims: ['sub', 'exp'],
        });
        payload = verified.payload;
        type = verified.protectedHeader.typ?.toLowerCase();
      } catch (error) {
        // Key set outages are our problem, not the caller's: they surface as 500 and never let a token through.
        if (isKeySetFailure(error)) throw new Error('key set unavailable', { cause: error });
        throw invalid(reasonOf(error));
      }

      const typeOk = type !== undefined && ACCESS_TOKEN_TYPES.includes(type);
      const isIdToken = ID_TOKEN_CLAIMS.some((claim) => claim in payload) || payload.token_use === 'id';
      if (isIdToken) throw invalid('id_token');
      if (config.requireAccessTokenType && !typeOk) throw invalid('token_type');
      if (!payload.sub) throw invalid('no_subject');

      const clientId = payload.client_id ?? payload.azp;
      return {
        token: '[redacted]',
        clientId: typeof clientId === 'string' ? clientId : 'unknown',
        scopes: scopesOf(payload),
        expiresAt: payload.exp ?? 0,
        resource: config.resourceUrl,
        extra: identityExtra({ iss: config.issuer, sub: payload.sub }),
      };
    },
  };
}

/** jose error codes and claim names are fixed strings; its messages are not used. */
function reasonOf(error: unknown): string {
  if (error instanceof errors.JWTClaimValidationFailed) return `${error.code}:${error.claim}`;
  return error instanceof errors.JOSEError ? error.code : 'unknown';
}

function isKeySetFailure(error: unknown): boolean {
  if (!(error instanceof errors.JOSEError)) return true;
  // The plain base class is what jose raises for a non-200 or non-JSON key set response.
  return (
    error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid || error.code === 'ERR_JOSE_GENERIC'
  );
}

/** Only scopes this server knows are kept, so token contents cannot grow the internal principal assertion. */
function scopesOf(payload: JWTPayload): string[] {
  const raw = payload.scope ?? payload.scp;
  const granted = typeof raw === 'string' ? raw.split(' ') : Array.isArray(raw) ? raw : [];
  return [SCOPES.catalogRead, SCOPES.projectsWrite].filter((scope) => granted.includes(scope));
}
