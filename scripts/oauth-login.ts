import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import {
  discoverAuthorizationServerMetadata,
  exchangeAuthorization,
  refreshAuthorization,
  startAuthorization,
  validateAuthorizationResponseIssuer,
  type AuthorizationServerMetadata,
  type OAuthTokens,
} from '@modelcontextprotocol/client';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import type { VerifiedIdentity } from '../apps/mcp/auth/caller.ts';
import { createOAuthResourceServer } from '../apps/mcp/auth/oauth.ts';
import { flag, integer, required } from '../packages/runtime/env.ts';

/**
 * Local sign-in for testing with a real authorization server (authorization code + PKCE S256).
 *   oauth-login login <name> <scope...>   prints an address to open in the browser and waits for the callback
 *   oauth-login refresh <name>            exchanges the stored refresh token
 *
 * Tokens go to OAUTH_LOGIN_DIR and are never printed. <name>.token holds the access token for smoke-remote.ts, and
 * <name>.owner.env holds the verified issuer and subject for seed-project-owner.ts.
 */
const CALLBACK_TIMEOUT_MS = 15 * 60_000;

const { env } = process;
const issuer = required(env, 'OAUTH_ISSUER');
const client = { client_id: required(env, 'OAUTH_CLIENT_ID') };
const resource = new URL(required(env, 'MCP_RESOURCE_URL'));
const port = integer(env, 'OAUTH_CALLBACK_PORT', 8941, 1024, 65_535);
const redirectUri = `http://127.0.0.1:${port}/callback`;
const directory = env.OAUTH_LOGIN_DIR ?? '.secrets/oauth';
const allowLoopbackHttp = flag(env, 'OAUTH_ALLOW_LOOPBACK_ISSUER', false);

const [command, name = '', ...scopes] = process.argv.slice(2);
const usageOk = (command === 'login' && scopes.length > 0) || (command === 'refresh' && scopes.length === 0);
if (!usageOk || !/^[a-z0-9-]{1,40}$/.test(name)) {
  console.error('Usage: oauth-login login <name> <scope...> | oauth-login refresh <name>');
  process.exit(2);
}
const file = (suffix: string) => join(directory, `${name}${suffix}`);

try {
  // The gateway's own startup checks and token rules, so that a token accepted here is one the gateway accepts.
  const gateway = await createOAuthResourceServer({
    mode: 'oauth',
    resourceUrl: resource,
    issuer,
    discoveryUrl: undefined,
    algorithms: ['RS256'],
    requireAccessTokenType: true,
    allowLoopbackHttp,
  });
  const metadata = await discoverAuthorizationServerMetadata(issuer);
  if (!metadata) throw new Error('the issuer publishes no authorization server metadata');

  const tokens = command === 'login' ? await signIn(metadata) : await refresh(metadata);
  store(tokens);
  report(tokens);

  const info = await gateway.verifier.verifyAccessToken(tokens.access_token).catch(() => undefined);
  if (!info) throw new Error('the gateway would refuse this token; fix the token settings at the issuer');
  const { iss, sub } = info.extra?.identity as VerifiedIdentity;
  write('.owner.env', `OWNER_ISSUER=${iss}\nOWNER_SUBJECT=${sub}\n`);
  console.log(`Verified with the gateway's rules. Usable scopes: ${info.scopes.join(' ') || 'none'}`);
} catch (error) {
  console.error(`Sign-in refused: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exit(1);
}

async function signIn(metadata: AuthorizationServerMetadata): Promise<OAuthTokens> {
  const state = randomBytes(32).toString('base64url');
  const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
    metadata,
    clientInformation: client,
    redirectUrl: redirectUri,
    scope: scopes.join(' '),
    state,
    resource,
    skipOfflineAccessConsentPrompt: true,
  });
  // Always ask who is signing in: the test users share one browser.
  authorizationUrl.searchParams.set('prompt', 'login');

  const callback = await waitForCallback(state, metadata, () => {
    console.log(`Open this address in your browser and sign in as "${name}":\n\n${authorizationUrl.href}\n`);
  });
  return exchangeAuthorization(issuer, {
    metadata,
    clientInformation: client,
    authorizationCode: callback.code,
    ...(callback.iss === undefined ? {} : { iss: callback.iss }),
    codeVerifier,
    redirectUri,
    resource,
  });
}

/** Listens for one authorization response and closes, whatever the outcome. */
function waitForCallback(
  state: string,
  metadata: AuthorizationServerMetadata,
  onReady: () => void,
): Promise<{ code: string; iss: string | undefined }> {
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      server.close();
      settle();
    };
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', redirectUri);
      if (req.method !== 'GET' || url.pathname !== '/callback') {
        res.writeHead(404).end();
        return;
      }
      const page = (status: number, text: string) =>
        res.writeHead(status, { 'content-type': 'text/plain', connection: 'close' }).end(text);
      try {
        const callback = checkCallback(url.searchParams, state, metadata);
        page(200, 'The response was received. You can close this window and return to the terminal.');
        finish(() => resolve(callback));
      } catch (error) {
        page(400, 'Sign-in refused. See the terminal.');
        finish(() => reject(error instanceof Error ? error : new Error('invalid callback')));
      }
    });
    const timer = setTimeout(
      () => finish(() => reject(new Error('no response from the browser in time'))),
      CALLBACK_TIMEOUT_MS,
    );
    server.on('error', (error) => finish(() => reject(error)));
    // Inside the toolbox container this must be 0.0.0.0; the port is then published on 127.0.0.1 only.
    server.listen(port, env.OAUTH_CALLBACK_BIND ?? '127.0.0.1', onReady);
  });
}

function checkCallback(params: URLSearchParams, state: string, metadata: AuthorizationServerMetadata) {
  const received = Buffer.from(params.get('state') ?? '');
  const expected = Buffer.from(state);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    throw new Error('the state in the callback does not match');
  }
  const iss = params.get('iss') ?? undefined;
  validateAuthorizationResponseIssuer({
    iss,
    expectedIssuer: metadata.issuer,
    issParameterSupported: metadata.authorization_response_iss_parameter_supported === true,
  });
  const error = params.get('error');
  if (error !== null) throw new Error(`the issuer answered "${error.replace(/[^\w.-]/g, '').slice(0, 60)}"`);
  const code = params.get('code');
  if (!code) throw new Error('the callback has no code');
  return { code, iss };
}

async function refresh(metadata: AuthorizationServerMetadata): Promise<OAuthTokens> {
  const stored = JSON.parse(readFileSync(file('.json'), 'utf8')) as Partial<OAuthTokens>;
  if (!stored.refresh_token) throw new Error('there is no stored refresh token; sign in with offline_access first');
  return refreshAuthorization(issuer, {
    metadata,
    clientInformation: client,
    refreshToken: stored.refresh_token,
    resource,
  });
}

function store(tokens: OAuthTokens): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  rmSync(file('.owner.env'), { force: true });
  write('.json', `${JSON.stringify(tokens)}\n`);
  write('.token', `${tokens.access_token}\n`);
}

function write(suffix: string, content: string): void {
  writeFileSync(file(suffix), content, { mode: 0o600 });
}

/** Only these fields are shown. The subject is left out on purpose. */
function report(tokens: OAuthTokens): void {
  const header = decodeProtectedHeader(tokens.access_token);
  const claims = decodeJwt(tokens.access_token);
  const scope = claims.scope ?? tokens.scope;
  console.log(
    [
      `issuer:        ${claims.iss}`,
      `audience:      ${[claims.aud].flat().join(', ')}`,
      `scopes:        ${typeof scope === 'string' ? scope : 'none'}`,
      `header type:   ${header.typ}`,
      `expires:       ${claims.exp === undefined ? 'never' : new Date(claims.exp * 1000).toISOString()}`,
      `refresh token: ${tokens.refresh_token ? 'yes' : 'no'}`,
    ].join('\n'),
  );
}
