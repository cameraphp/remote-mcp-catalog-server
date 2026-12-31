import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RESOURCE, startIssuer } from '../support/issuer.ts';
import { createOAuthFlow, type FlowOptions } from '../support/oauth-flow.ts';
import { tempDbPath } from '../support/store.ts';

const CLIENT_ID = 'lab-test-client';
const SCRIPT = fileURLToPath(new URL('../../scripts/oauth-login.ts', import.meta.url));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function setup(
  t: TestContext,
  alterCallback?: FlowOptions['alterCallback'],
  claims: Record<string, unknown> = {},
) {
  const issuer = await startIssuer(t, { authorization_response_iss_parameter_supported: true });
  const port = await freePort();
  const flow = createOAuthFlow({
    clientId: CLIENT_ID,
    redirectUri: `http://127.0.0.1:${port}/callback`,
    resource: RESOURCE,
    issuer: () => issuer.issuer,
    signAccessToken: (scope) => issuer.sign({ sub: 'private-subject', scope, ...claims }),
    ...(alterCallback ? { alterCallback } : {}),
  });
  issuer.useFlow(flow);
  const directory = join(dirname(tempDbPath(t)), 'oauth');
  const env = {
    PATH: process.env.PATH ?? '',
    OAUTH_ISSUER: issuer.issuer,
    OAUTH_CLIENT_ID: CLIENT_ID,
    MCP_RESOURCE_URL: RESOURCE,
    OAUTH_CALLBACK_PORT: String(port),
    OAUTH_LOGIN_DIR: directory,
    OAUTH_ALLOW_LOOPBACK_ISSUER: 'true',
  };

  /** Runs the script and, like a browser, follows the printed address to the callback. */
  const run = async (...args: string[]) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    let output = '';
    let page: Promise<string> | undefined;
    const onData = (chunk: Buffer) => {
      output += chunk.toString('utf8');
      const address = /^(http:\/\/127\.0\.0\.1:\d+\/authorize\?\S+)\n/m.exec(output)?.[1];
      if (address && !page) page = fetch(address).then((response) => response.text());
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
    return { code, output, page: (await page) ?? '' };
  };
  const stored = (name: string) =>
    JSON.parse(readFileSync(join(directory, `${name}.json`), 'utf8')) as Record<string, string>;
  return { issuer, flow, directory, run, stored };
}

test('R-LOGIN-1 sign-in uses code + PKCE, state and the exact resource, and prints no secret', async (t) => {
  const { flow, issuer, directory, run, stored } = await setup(t);
  const login = await run('login', 'user1', 'catalog:read', 'projects:write', 'offline_access');
  assert.equal(login.code, 0, login.output);

  const [authorization] = flow.authorizations;
  assert.equal(authorization?.get('resource'), RESOURCE);
  assert.equal(authorization?.get('scope'), 'catalog:read projects:write offline_access');
  assert.equal(authorization?.get('code_challenge_method'), 'S256');
  assert.ok((authorization?.get('state') ?? '').length >= 32);
  assert.equal(flow.tokenRequests[0]?.get('resource'), RESOURCE);
  assert.equal(flow.tokenRequests[0]?.get('client_secret'), null);

  const first = stored('user1');
  assert.ok(first.access_token && first.refresh_token);
  assert.equal(readFileSync(join(directory, 'user1.token'), 'utf8').trim(), first.access_token);
  // The owner file feeds the seed command without showing the subject on screen.
  assert.match(readFileSync(join(directory, 'user1.owner.env'), 'utf8'), /^OWNER_SUBJECT=private-subject$/m);
  for (const expected of [issuer.issuer, RESOURCE, 'at+jwt', 'catalog:read projects:write']) {
    assert.ok(login.output.includes(expected), expected);
  }
  for (const secret of [first.access_token, first.refresh_token, 'private-subject']) {
    assert.ok(secret && !login.output.includes(secret) && !login.page.includes(secret));
  }

  const refresh = await run('refresh', 'user1');
  assert.equal(refresh.code, 0, refresh.output);
  assert.equal(flow.tokenRequests[1]?.get('grant_type'), 'refresh_token');
  assert.equal(flow.tokenRequests[1]?.get('resource'), RESOURCE);
  assert.notEqual(stored('user1').refresh_token, first.refresh_token, 'the rotated refresh token is stored');
  assert.ok(!refresh.output.includes(stored('user1').access_token ?? 'missing'));
});

test('R-LOGIN-2 a wrong state or issuer in the callback stops the sign-in before the code is used', async (t) => {
  const cases: Record<string, (params: URLSearchParams) => void> = {
    'wrong state': (params) => params.set('state', 'someone-elses-state'),
    'missing state': (params) => params.delete('state'),
    'wrong issuer': (params) => params.set('iss', 'https://evil.example.test/'),
    'missing issuer although advertised': (params) => params.delete('iss'),
    'error response': (params) => {
      params.delete('code');
      params.set('error', 'access_denied');
    },
  };
  await Promise.all(
    Object.entries(cases).map(([name, alter]) =>
      t.test(name, async (st) => {
        const { flow, directory, run } = await setup(st, alter);
        const result = await run('login', 'user1', 'catalog:read');
        assert.equal(result.code, 1, result.output);
        assert.match(result.output, /Sign-in refused/);
        assert.equal(flow.authorizations.length, 1);
        assert.equal(flow.tokenRequests.length, 0);
        assert.ok(!existsSync(join(directory, 'user1.json')));
      }),
    ),
  );
});

test('R-LOGIN-3 a token the gateway would refuse is reported and gets no owner file', async (t) => {
  const { directory, run } = await setup(t, undefined, { aud: 'https://other.example.test/mcp' });
  const result = await run('login', 'user1', 'catalog:read');
  assert.equal(result.code, 1);
  assert.match(result.output, /gateway would refuse/);
  assert.ok(!existsSync(join(directory, 'user1.owner.env')));
});
