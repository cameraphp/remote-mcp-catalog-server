import { createHash, timingSafeEqual } from 'node:crypto';
import { OAuthError, OAuthErrorCode, type OAuthTokenVerifier } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { SCOPES } from '../../../packages/contracts/internal.ts';
import { ConfigError } from '../../../packages/runtime/env.ts';
import { identityExtra } from './caller.ts';

export const LOCAL_ISSUER = 'urn:lab:local';

const localTokensSchema = z
  .array(
    z.strictObject({
      token: z.string().min(32),
      sub: z.string().min(1),
      scopes: z.array(z.enum([SCOPES.catalogRead, SCOPES.projectsWrite])).min(1),
    }),
  )
  .min(1)
  .max(10);
export type LocalToken = z.infer<typeof localTokensSchema>[number];

/** LOCAL_TOKENS is base64url-encoded JSON, so that env files need no quoting. */
export function parseLocalTokens(encoded: string): LocalToken[] {
  try {
    return localTokensSchema.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')));
  } catch {
    throw new ConfigError('LOCAL_TOKENS is not valid. Generate it with scripts/setup-local.ts.');
  }
}

const digest = (token: string) => createHash('sha256').update(token).digest();

/** Static tokens for synthetic principals on this machine. This is not OAuth. */
export function createLocalBearerVerifier(tokens: readonly LocalToken[]): OAuthTokenVerifier {
  const known = tokens.map(({ token, sub, scopes }) => ({ hash: digest(token), sub, scopes }));
  return {
    verifyAccessToken: (token) => {
      const actual = digest(token);
      const match = known.find((candidate) => timingSafeEqual(candidate.hash, actual));
      if (!match) return Promise.reject(new OAuthError(OAuthErrorCode.InvalidToken, 'Unknown token'));
      return Promise.resolve({
        token: '[redacted]',
        clientId: 'local-bearer',
        scopes: [...match.scopes],
        expiresAt: Math.floor(Date.now() / 1000) + 300,
        extra: identityExtra({ iss: LOCAL_ISSUER, sub: match.sub }),
      });
    },
  };
}
