import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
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
