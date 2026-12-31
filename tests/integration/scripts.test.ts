import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { RESOURCE, startIssuer } from '../support/issuer.ts';
import { startLab } from '../support/lab.ts';
import { tempDbPath } from '../support/store.ts';

const run = promisify(execFile);
const script = (name: string) => fileURLToPath(new URL(`../../scripts/${name}`, import.meta.url));

test('the remote smoke client works against a loopback gateway and labels it as such', async (t) => {
  const lab = await startLab(t);
  const tokenFile = `${tempDbPath(t)}.token`;
  writeFileSync(tokenFile, lab.tokens.readerA);
  const env = { PATH: process.env.PATH, REMOTE_MCP_URL: `${lab.gateway.url}/mcp`, REMOTE_MCP_TOKEN_FILE: tokenFile };

  await assert.rejects(run(process.execPath, [script('smoke-remote.ts')], { env }), /https is required/);
  const { stdout } = await run(process.execPath, [script('smoke-remote.ts')], {
    env: { ...env, SMOKE_ALLOW_LOOPBACK: 'true' },
  });
  const proof = JSON.parse(stdout) as { evidence: string; tools: string[]; anonymous_status: number };
  assert.match(proof.evidence, /not remote evidence/);
  assert.equal(proof.tools.length, 4);
  assert.equal(proof.anonymous_status, 401);
  assert.ok(!stdout.includes(lab.tokens.readerA));
});

test('the demo client completes the designer workflow', async (t) => {
  const lab = await startLab(t);
  const { stdout } = await run(process.execPath, [script('demo-client.ts')], {
    env: {
      PATH: process.env.PATH,
      MCP_URL: `${lab.gateway.url}/mcp`,
      TOKEN_WRITER_A: lab.tokens.writerA,
      TOKEN_READER_A: lab.tokens.readerA,
      TOKEN_WRITER_B: lab.tokens.writerB,
    },
  });
  assert.match(stdout, /All checks of phase "workflow" passed/);
});

test('the live check passes its phases against a loopback gateway and prints nothing private', async (t) => {
  const lab = await startLab(t);
  const directory = dirname(tempDbPath(t));
  writeFileSync(join(directory, 'owner.token'), lab.tokens.writerA);
  writeFileSync(join(directory, 'read.token'), lab.tokens.readerA);
  writeFileSync(join(directory, 'other.token'), lab.tokens.writerB);
  const env = { PATH: process.env.PATH, MCP_URL: `${lab.gateway.url}/mcp`, OAUTH_LOGIN_DIR: directory };
  const check = async (...args: string[]) =>
    (await run(process.execPath, [script('live-check.ts'), ...args], { env: { ...env, LIVE_ALLOW_LOOPBACK: 'true' } }))
      .stdout;

  await assert.rejects(
    run(process.execPath, [script('live-check.ts'), 'reader', 'read'], { env }),
    /https is required/,
  );
  const outputs = [
    await check('writer', 'owner', 'live-check-key-1'),
    await check('replay', 'owner', 'live-check-key-1'),
    await check('reader', 'read'),
    await check('other-user', 'other', 'owner'),
  ].join('\n');
  assert.match(outputs, /the same save again changes nothing/);
  assert.match(outputs, /still stored/);
  assert.match(outputs, /403 insufficient_scope/);
  assert.match(outputs, /PROJECT_NOT_FOUND/);
  for (const token of Object.values(lab.tokens)) assert.ok(!outputs.includes(token));
  assert.doesNotMatch(outputs, /prj_|Live check note/);

  // A read-only token must fail the writer phase: the check has to be able to fail.
  await assert.rejects(check('writer', 'read'));
});

test('the live check sees 401 for a missing, a changed and an ID token', async (t) => {
  const issuer = await startIssuer(t);
  const lab = await startLab(t, {
    gatewayEnv: {
      AUTH_MODE: 'oauth',
      LOCAL_TOKENS: '',
      MCP_RESOURCE_URL: RESOURCE,
      OAUTH_ISSUER: issuer.issuer,
      OAUTH_ALGORITHMS: 'RS256',
    },
  });
  const directory = dirname(tempDbPath(t));
  const idToken = await issuer.sign({ aud: 'test-client' }, { typ: 'JWT' });
  writeFileSync(join(directory, 'user.token'), await issuer.sign());
  writeFileSync(join(directory, 'user.json'), JSON.stringify({ id_token: idToken }));
  const { stdout } = await run(process.execPath, [script('live-check.ts'), 'rejected', 'user'], {
    env: {
      PATH: process.env.PATH,
      MCP_URL: `${lab.gateway.url}/mcp`,
      OAUTH_LOGIN_DIR: directory,
      LIVE_ALLOW_LOOPBACK: 'true',
    },
  });
  assert.equal(stdout.match(/^PASS .*: 401$/gm)?.length, 3);
});
