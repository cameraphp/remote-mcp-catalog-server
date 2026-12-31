import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { hostHeaderValidation } from '@modelcontextprotocol/express';
import {
  bearerAuthChallengeResponse,
  OAuthError,
  OAuthErrorCode,
  verifyBearerToken,
  type AuthInfo,
  type VerifyBearerTokenOptions,
} from '@modelcontextprotocol/server';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { describeError, type Logger } from '../../packages/runtime/log.ts';
import type { VerifiedIdentity } from './auth/caller.ts';

/** HTTP middleware in front of the MCP handler. */

// A new key per process: identifiers in the logs can be correlated but not reversed or joined across restarts.
const logKey = randomBytes(32);
const identityOf = (auth: AuthInfo | undefined) => auth?.extra?.identity as VerifiedIdentity | undefined;
const principalKey = (identity: VerifiedIdentity) => JSON.stringify([identity.iss, identity.sub]);
const redactPrincipal = (identity: VerifiedIdentity) =>
  createHmac('sha256', logKey).update(principalKey(identity)).digest('hex').slice(0, 12);

const KNOWN_PATHS = /^\/(mcp|healthz|readyz|\.well-known\/oauth-protected-resource(\/mcp)?)$/;

export function requestLog(log: Logger): RequestHandler {
  return (req, res, next) => {
    const started = performance.now();
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    const path = KNOWN_PATHS.test(req.path) ? req.path : 'other';
    res.on('close', () => {
      const identity = identityOf(req.auth);
      log('http', {
        request_id: requestId,
        method: req.method,
        path,
        status: res.statusCode,
        completed: res.writableFinished,
        principal: identity && redactPrincipal(identity),
        duration_ms: Math.round(performance.now() - started),
      });
    });
    next();
  };
}

/**
 * Bearer check for /mcp. A 401 names every scope a sign-in should ask for, because clients request exactly the scopes in
 * that challenge. A 403 names only the scopes this check needs. The SDK's Express middleware uses one list for both.
 */
export function authenticate(
  options: VerifyBearerTokenOptions & { signInScopes: string[]; log: Logger },
): RequestHandler {
  const { signInScopes, log, ...check } = options;
  return async (req, res, next) => {
    try {
      req.auth = await verifyBearerToken(req.headers.authorization, check);
    } catch (error) {
      const needsSignIn = error instanceof OAuthError && error.code === String(OAuthErrorCode.InvalidToken);
      const response = bearerAuthChallengeResponse(error, {
        ...check,
        requiredScopes: needsSignIn ? signInScopes : (check.requiredScopes ?? []),
      });
      log('auth_refused', {
        request_id: res.locals.requestId as string,
        status: response.status,
        reason: refusalReason(error),
      });
      const challenge = response.headers.get('WWW-Authenticate');
      if (challenge !== null) res.set('WWW-Authenticate', challenge);
      res.status(response.status).json(await response.json());
      return;
    }
    next();
  };
}

/** The verifier's reason code or the OAuth error code. Neither contains anything from the token. */
function refusalReason(error: unknown): string {
  if (error instanceof Error && typeof error.cause === 'string') return error.cause;
  if (error instanceof OAuthError) return error.code;
  return describeError(error instanceof Error && error.cause !== undefined ? error.cause : error);
}

/** Passes the request ID to the tools together with the verified identity. */
export const attachRequestId: RequestHandler = (req, res, next) => {
  if (req.auth) req.auth.extra = { ...req.auth.extra, requestId: res.locals.requestId as string };
  next();
};

export const allowHosts = (hosts: string[]): RequestHandler => hostHeaderValidation(hosts);

/**
 * Exact scheme + host + port match for a present Origin; the SDK helper compares host names only. Clients that are not
 * browsers send no Origin and pass.
 */
export function allowOrigins(origins: readonly string[]): RequestHandler {
  const allowed = new Set(origins);
  return (req, res, next) => {
    const origin = req.get('origin');
    if (origin === undefined) {
      next();
      return;
    }
    res.vary('Origin');
    if (!allowed.has(origin)) {
      sendRpcError(res, 403, -32000, 'Origin not allowed');
      return;
    }
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Expose-Headers', 'WWW-Authenticate, Retry-After');
    if (req.method === 'OPTIONS') {
      res.set('Access-Control-Allow-Methods', 'POST');
      res.set(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Method, Mcp-Name',
      );
      res.set('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }
    next();
  };
}

const WINDOW_MS = 60_000;
const MAX_TRACKED_KEYS = 10_000;

/** Fixed one-minute window in memory. It is per process, which matches the single-instance scope of this lab. */
class RateLimiter {
  readonly #limit: number;
  readonly #windows = new Map<string, { count: number; resetsAt: number }>();

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** Seconds to wait, or 0 when the request is allowed. */
  hit(key: string, now = Date.now()): number {
    let window = this.#windows.get(key);
    if (!window || window.resetsAt <= now) {
      if (!window && this.#windows.size >= MAX_TRACKED_KEYS) this.#evict(now);
      window = { count: 0, resetsAt: now + WINDOW_MS };
      this.#windows.set(key, window);
    }
    window.count += 1;
    return window.count > this.#limit ? Math.ceil((window.resetsAt - now) / 1000) : 0;
  }

  #evict(now: number): void {
    for (const [key, window] of this.#windows) if (window.resetsAt <= now) this.#windows.delete(key);
    const oldest = this.#windows.keys().next();
    if (this.#windows.size >= MAX_TRACKED_KEYS && !oldest.done) this.#windows.delete(oldest.value);
  }
}

function rateLimit(limit: number, keyOf: (req: Parameters<RequestHandler>[0]) => string | undefined): RequestHandler {
  const limiter = new RateLimiter(limit);
  return (req, res, next) => {
    const wait = limiter.hit(keyOf(req) ?? 'unknown');
    if (wait === 0) {
      next();
      return;
    }
    res.set('Retry-After', String(wait));
    sendRpcError(res, 429, -32000, 'Too many requests');
  };
}

export const limitByIp = (limit: number) => rateLimit(limit, (req) => req.ip);
export const limitByPrincipal = (limit: number) =>
  rateLimit(limit, (req) => {
    const identity = identityOf(req.auth);
    return identity && principalKey(identity);
  });

export function handleErrors(log: Logger): ErrorRequestHandler {
  return (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status = error instanceof Error && 'status' in error ? Number(error.status) : 500;
    if (status === 413) sendRpcError(res, 413, -32600, 'Request body too large');
    else if (status >= 400 && status < 500) sendRpcError(res, 400, -32700, 'The request body could not be read');
    else {
      log('unexpected_error', { request_id: res.locals.requestId as string, error: describeError(error) });
      sendRpcError(res, 500, -32603, 'Internal error');
    }
  };
}

function sendRpcError(res: Response, status: number, code: number, message: string): void {
  res.status(status).json({ jsonrpc: '2.0', id: null, error: { code, message } });
}
