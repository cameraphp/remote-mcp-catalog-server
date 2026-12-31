import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';
import type { OAuthFlow } from './oauth-flow.ts';

/**
 * A controlled key server for verification tests. It publishes discovery metadata and a JWKS and signs whatever claims a
 * test asks for. Authorization and token endpoints exist only when a test plugs in oauth-flow.ts, and nobody signs in
 * there, so passing these tests is not a live OAuth flow.
 */
export interface TestIssuer {
  issuer: string;
  jwksRequests: () => number;
  failJwks: (fail: boolean) => void;
  useFlow: (flow: OAuthFlow) => void;
  sign: (claims?: Record<string, unknown>, options?: SignOptions) => Promise<string>;
  publicJwk: JWK;
}

export interface SignOptions {
  typ?: string;
  key?: CryptoKey;
  expiresIn?: string;
  omit?: string[];
}

export const RESOURCE = 'https://mcp.example.test/mcp';

export async function startIssuer(t: TestContext, metadata: Record<string, unknown> = {}): Promise<TestIssuer> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const publicJwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  let jwksRequests = 0;
  let jwksDown = false;
  let issuer = '';
  let flow: OAuthFlow | undefined;

  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/.well-known/oauth-authorization-server') {
      send(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        ...metadata,
      });
    } else if (req.url === '/jwks') {
      jwksRequests += 1;
      if (jwksDown) send(500, {});
      else send(200, { keys: [publicJwk] });
    } else {
      void (flow?.handle(req, res) ?? Promise.resolve(false)).then((handled) => {
        if (!handled) send(404, {});
      });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    publicJwk,
    jwksRequests: () => jwksRequests,
    failJwks: (fail) => {
      jwksDown = fail;
    },
    useFlow: (next) => {
      flow = next;
    },
    sign: async (claims = {}, options = {}) => {
      const now = Math.floor(Date.now() / 1000);
      const payload: Record<string, unknown> = {
        iss: issuer,
        aud: RESOURCE,
        sub: 'user-1',
        client_id: 'shared-client',
        scope: 'catalog:read projects:write',
        iat: now,
        exp: now + 300,
        ...claims,
      };
      for (const claim of options.omit ?? []) delete payload[claim];
      return new SignJWT(payload)
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key', typ: options.typ ?? 'at+jwt' })
        .sign(options.key ?? privateKey);
    },
  };
}
