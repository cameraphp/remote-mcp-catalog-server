import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { generateKeyPair, SignJWT, UnsecuredJWT } from 'jose';
import { RESOURCE, startIssuer } from '../support/issuer.ts';
import { startLab, startService, structured, toolError, type Lab } from '../support/lab.ts';

const METADATA_URL = 'https://mcp.example.test/.well-known/oauth-protected-resource/mcp';

const oauthEnv = (issuer: string) => ({
  AUTH_MODE: 'oauth',
  LOCAL_TOKENS: '',
  MCP_RESOURCE_URL: RESOURCE,
  OAUTH_ISSUER: issuer,
  OAUTH_ALGORITHMS: 'RS256',
});

const callSave = (lab: Lab, token: string) =>
  fetch(`${lab.gateway.url}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'save_to_project',
        arguments: { product_id: 'prd_sb_001', quantity: 1, idempotency_key: 'oauth-key-001' },
      },
    }),
  });

test('OAuth resource server with controlled keys (not a live OAuth flow)', async (t) => {
  const issuer = await startIssuer(t);
  const lab = await startLab(t, { gatewayEnv: oauthEnv(issuer.issuer) });

  await t.test('R-AUTH-2 a valid access token can use the tools', async () => {
    const client = await lab.connect(await issuer.sign());
    assert.equal(structured(await client.callTool({ name: 'search_catalog', arguments: {} })).total_matches, 30);
    const listed = await lab.connect(await issuer.sign({ aud: ['https://other.example.test', RESOURCE] }));
    structured(await listed.callTool({ name: 'search_catalog', arguments: {} }));
  });

  await t.test('R-AUTH-2 invalid tokens get 401 with a discovery challenge', async () => {
    const now = Math.floor(Date.now() / 1000);
    const foreignKey = (await generateKeyPair('RS256')).privateKey;
    const publicKeyAsSecret = new TextEncoder().encode(JSON.stringify(issuer.publicJwk));
    const claims = { iss: issuer.issuer, aud: RESOURCE, sub: 'user-1', scope: 'catalog:read projects:write' };
    const invalid: Record<string, string> = {
      expired: await issuer.sign({ iat: now - 600, exp: now - 300 }),
      'not yet valid': await issuer.sign({ nbf: now + 300 }),
      'forged signature': await issuer.sign({}, { key: foreignKey }),
      'unsigned (alg none)': new UnsecuredJWT(claims).setExpirationTime('5m').encode(),
      'HMAC with the public key': await new SignJWT(claims)
        .setProtectedHeader({ alg: 'HS256', kid: 'test-key', typ: 'at+jwt' })
        .setExpirationTime('5m')
        .sign(publicKeyAsSecret),
      'wrong issuer': await issuer.sign({ iss: 'https://evil.example.test' }),
      'wrong audience': await issuer.sign({ aud: 'https://other.example.test/mcp' }),
      'audience is only the origin': await issuer.sign({ aud: 'https://mcp.example.test' }),
      'ID token for the client': await issuer.sign({ aud: 'shared-client', nonce: 'n' }, { typ: 'JWT' }),
      'ID token with our audience': await issuer.sign({ nonce: 'n' }),
      'generic JWT type': await issuer.sign({}, { typ: 'JWT' }),
      'no subject': await issuer.sign({}, { omit: ['sub'] }),
      'no expiry': await issuer.sign({}, { omit: ['exp'] }),
      garbage: 'not.a.jwt',
    };
    for (const [name, token] of Object.entries(invalid)) {
      const response = await callSave(lab, token);
      assert.equal(response.status, 401, name);
      const challenge = response.headers.get('www-authenticate') ?? '';
      assert.ok(challenge.includes(`resource_metadata="${METADATA_URL}"`), name);
      assert.match(challenge, /scope="catalog:read projects:write"/, name);
      assert.doesNotMatch(challenge, /projects:read|offline_access/, name);
    }
  });

  await t.test('R-AUTH-3 missing scopes give 403 with the scopes this operation needs', async () => {
    const readOnly = await callSave(lab, await issuer.sign({ scope: 'catalog:read' }));
    assert.equal(readOnly.status, 403);
    const challenge = readOnly.headers.get('www-authenticate') ?? '';
    assert.match(challenge, /error="insufficient_scope"/);
    assert.match(challenge, /scope="catalog:read projects:write"/);
    assert.ok(challenge.includes(`resource_metadata="${METADATA_URL}"`));

    const unrelated = await callSave(lab, await issuer.sign({ scope: 'openid profile' }));
    assert.equal(unrelated.status, 403);
    assert.match(unrelated.headers.get('www-authenticate') ?? '', /scope="catalog:read"/);
  });

  await t.test('R-AUTH-4/5 metadata is public, exact and independent of request headers', async () => {
    for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
      const response = await fetch(`${lab.gateway.url}${path}`, {
        headers: { 'x-forwarded-host': 'evil.example.test', forwarded: 'host=evil.example.test;proto=http' },
      });
      assert.equal(response.status, 200, path);
      assert.deepEqual(await response.json(), {
        resource: RESOURCE,
        authorization_servers: [issuer.issuer],
        scopes_supported: ['catalog:read', 'projects:write'],
        bearer_methods_supported: ['header'],
        resource_name: 'Synthetic furniture catalog (lab)',
      });
    }
  });

  await t.test('R-AUTH-2 ownership follows issuer + subject, never the shared client ID', async () => {
    const run = promisify(execFile);
    const script = fileURLToPath(new URL('../../scripts/seed-project-owner.ts', import.meta.url));
    const { stdout } = await run(process.execPath, [script], {
      env: {
        PATH: process.env.PATH,
        DB_PATH: lab.backendEnv.DB_PATH,
        CURSOR_SECRET: lab.backendEnv.CURSOR_SECRET,
        OWNER_ISSUER: issuer.issuer,
        OWNER_SUBJECT: 'user-1',
      },
    });
    assert.match(stdout, /prj_/);
    assert.doesNotMatch(stdout, /user-1/);

    const args = { product_id: 'prd_sb_001', quantity: 1, idempotency_key: 'oauth-key-002' };
    const owner = await lab.connect(await issuer.sign({ sub: 'user-1' }));
    const stranger = await lab.connect(await issuer.sign({ sub: 'user-2' }));
    const saved = structured(await owner.callTool({ name: 'save_to_project', arguments: args }));
    for (const extra of [{}, { project_id: saved.project_id }]) {
      const denied = await stranger.callTool({ name: 'save_to_project', arguments: { ...args, ...extra } });
      assert.equal(toolError(denied).code, 'PROJECT_NOT_FOUND');
    }
    // A local fixture owner's subject under this issuer is a different person.
    const lookalike = await lab.connect(await issuer.sign({ sub: 'designer-a' }));
    const denied = await lookalike.callTool({ name: 'save_to_project', arguments: args });
    assert.equal(toolError(denied).code, 'PROJECT_NOT_FOUND');
  });

  await t.test('R-SEC-3 refusals are logged with a reason and without token contents', () => {
    const logs = lab.gateway.logs();
    for (const reason of ['ERR_JWT_EXPIRED', 'ERR_JWT_CLAIM_VALIDATION_FAILED:aud', 'token_type', 'id_token']) {
      assert.ok(logs.includes(`"event":"auth_refused"`) && logs.includes(`"reason":"${reason}"`), reason);
    }
    assert.doesNotMatch(logs, /eyJ|user-1|other\.example\.test|shared-client/);
  });

  await t.test('R-SEC-2 the key set is cached between requests', () => {
    assert.ok(issuer.jwksRequests() <= 2, `${issuer.jwksRequests()} JWKS requests`);
  });
});

test('R-AUTH-2 an unreachable key set never lets a token through', async (t) => {
  const issuer = await startIssuer(t);
  issuer.failJwks(true);
  const lab = await startLab(t, { gatewayEnv: oauthEnv(issuer.issuer) });
  const response = await callSave(lab, await issuer.sign());
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /jwks|127\.0\.0\.1/i);
});

test('R-SEC-4 the gateway refuses to start with an unsuitable authorization server', async (t) => {
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['issuer mismatch', { issuer: 'https://other.example.test' }, /issuer/],
    ['no S256 PKCE', { code_challenge_methods_supported: ['plain'] }, /S256/],
    ['insecure key set', { jwks_uri: 'http://keys.example.test/jwks' }, /jwks_uri/],
  ];
  await Promise.all(
    cases.map(async ([name, metadata, reason]) => {
      const issuer = await startIssuer(t, metadata);
      const env = {
        ...oauthEnv(issuer.issuer),
        DEPLOYMENT: 'local',
        BACKEND_URL: 'http://127.0.0.1:9',
        SERVICE_CREDENTIAL: 'f'.repeat(64),
        ALLOWED_HOSTS: 'localhost',
      };
      await assert.rejects(startService('apps/mcp/main.ts', env), (error: Error) => {
        assert.match(error.message, /startup_failed/, name);
        assert.match(error.message, reason, name);
        return true;
      });
    }),
  );
});
