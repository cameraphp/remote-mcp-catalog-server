import type { AuthInfo } from '@modelcontextprotocol/server';
import { principalSchema } from '../../../packages/contracts/internal.ts';
import type { Caller } from '../backend-client.ts';

/** Identity that a verifier attaches to AuthInfo.extra after checking the token. */
export interface VerifiedIdentity {
  iss: string;
  sub: string;
}

export const identityExtra = (identity: VerifiedIdentity) => ({ identity });

/** The verified caller of this request. Throws if a request got here without passing the auth gate. */
export function callerOf(authInfo: AuthInfo | undefined): Caller {
  const identity = authInfo?.extra?.identity as VerifiedIdentity | undefined;
  const requestId = authInfo?.extra?.requestId;
  if (!authInfo || !identity || typeof requestId !== 'string') throw new Error('unauthenticated request');
  return {
    principal: principalSchema.parse({ iss: identity.iss, sub: identity.sub, scopes: authInfo.scopes }),
    requestId,
  };
}
