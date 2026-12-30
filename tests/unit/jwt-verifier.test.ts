import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalJWKSet } from 'jose';
import { createJwtVerifier } from '../../apps/mcp/auth/oauth.ts';
import { RESOURCE, startIssuer } from '../support/issuer.ts';

test('R-AUTH-2 relaxing the token type still refuses ID tokens', async (t) => {
  const issuer = await startIssuer(t);
  const verifier = (requireAccessTokenType: boolean) =>
    createJwtVerifier(
      {
        mode: 'oauth',
        resourceUrl: new URL(RESOURCE),
        issuer: issuer.issuer,
        discoveryUrl: undefined,
        algorithms: ['RS256'],
        requireAccessTokenType,
        allowLoopbackHttp: true,
      },
      createLocalJWKSet({ keys: [issuer.publicJwk] }),
    );

  const generic = await issuer.sign({ scope: 'catalog:read projects:read offline_access' }, { typ: 'JWT' });
  await assert.rejects(verifier(true).verifyAccessToken(generic));
  const accepted = await verifier(false).verifyAccessToken(generic);
  assert.deepEqual(accepted.scopes, ['catalog:read'], 'scopes unknown to MCP clients are dropped');
  assert.ok(!JSON.stringify(accepted).includes(generic), 'the raw token is not kept');

  for (const claims of [{ nonce: 'n' }, { at_hash: 'h' }, { token_use: 'id' }]) {
    const idToken = await issuer.sign(claims, { typ: 'JWT' });
    await assert.rejects(verifier(false).verifyAccessToken(idToken), JSON.stringify(claims));
  }
});
