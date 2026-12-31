import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Authorization and token endpoints for the controlled issuer. They approve every request without a user, a password or a
 * consent page, and check what a real server would check: exact redirect URI, resource, PKCE and single-use codes.
 */
export interface FlowOptions {
  clientId: string;
  redirectUri: string;
  resource: string;
  issuer: () => string;
  signAccessToken: (scope: string) => Promise<string>;
  /** Lets a test tamper with the parameters of the authorization response. */
  alterCallback?: (params: URLSearchParams) => void;
}

export interface OAuthFlow {
  /** Parameters of every accepted or refused request, for assertions. */
  authorizations: URLSearchParams[];
  tokenRequests: URLSearchParams[];
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
}

const random = () => randomBytes(24).toString('base64url');

export function createOAuthFlow(options: FlowOptions): OAuthFlow {
  const codes = new Map<string, { challenge: string; scope: string }>();
  const refreshTokens = new Map<string, string>();
  const authorizations: URLSearchParams[] = [];
  const tokenRequests: URLSearchParams[] = [];

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const commonOk = (params: URLSearchParams) =>
    params.get('client_id') === options.clientId && params.get('resource') === options.resource;

  const issueTokens = async (res: ServerResponse, scope: string) => {
    const granted = scope.split(' ');
    const refreshToken = random();
    if (granted.includes('offline_access')) refreshTokens.set(refreshToken, scope);
    json(res, 200, {
      access_token: await options.signAccessToken(
        granted.filter((name) => !['openid', 'offline_access'].includes(name)).join(' '),
      ),
      token_type: 'Bearer',
      expires_in: 300,
      scope,
      ...(granted.includes('offline_access') ? { refresh_token: refreshToken } : {}),
    });
  };

  return {
    authorizations,
    tokenRequests,
    async handle(req, res) {
      const url = new URL(req.url ?? '/', options.issuer());
      if (url.pathname === '/authorize') {
        const params = url.searchParams;
        authorizations.push(params);
        const ok =
          commonOk(params) &&
          params.get('response_type') === 'code' &&
          params.get('redirect_uri') === options.redirectUri &&
          params.get('code_challenge_method') === 'S256';
        if (!ok) {
          json(res, 400, { error: 'invalid_request' });
          return true;
        }
        const code = random();
        codes.set(code, { challenge: params.get('code_challenge') ?? '', scope: params.get('scope') ?? '' });
        const callback = new URLSearchParams({ code, state: params.get('state') ?? '', iss: options.issuer() });
        options.alterCallback?.(callback);
        res.writeHead(302, { location: `${options.redirectUri}?${callback.toString()}` }).end();
        return true;
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += String(chunk);
        const params = new URLSearchParams(body);
        tokenRequests.push(params);
        if (params.get('grant_type') === 'refresh_token') {
          const presented = params.get('refresh_token') ?? '';
          const scope = refreshTokens.get(presented);
          refreshTokens.delete(presented);
          if (scope === undefined || !commonOk(params)) json(res, 400, { error: 'invalid_grant' });
          else await issueTokens(res, scope);
          return true;
        }
        const grant = codes.get(params.get('code') ?? '');
        codes.delete(params.get('code') ?? '');
        const verifier = params.get('code_verifier') ?? '';
        const pkceOk = grant?.challenge === createHash('sha256').update(verifier).digest('base64url');
        if (!grant || !pkceOk || !commonOk(params) || params.get('redirect_uri') !== options.redirectUri) {
          json(res, 400, { error: 'invalid_grant' });
        } else await issueTokens(res, grant.scope);
        return true;
      }
      return false;
    },
  };
}
