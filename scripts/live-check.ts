import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { flag, required } from '../packages/runtime/env.ts';

/**
 * Checks a running gateway with tokens from a real sign-in, stored by oauth-login.ts as <name>.token and <name>.json.
 *   live-check writer <name> [key]              the four tools; the save runs twice with the same key
 *   live-check replay <name> <key>              the same save again, for example after a backend restart
 *   live-check reader <name>                    reads work and a save gets 403
 *   live-check other-user <name> <owner name>   a save to the owner's project is refused, a save to the own one works
 *   live-check rejected <name>                  no token, a changed token and the stored ID token get 401
 *
 * It prints no token, user, project ID or note.
 */
const { env } = process;
const url = new URL(required(env, 'MCP_URL'));
const isLoopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
assert.ok(url.protocol === 'https:' || (isLoopback && flag(env, 'LIVE_ALLOW_LOOPBACK', false)), 'https is required');
const directory = env.OAUTH_LOGIN_DIR ?? '.secrets/oauth';
const [phase, name = '', extra] = process.argv.slice(2);

const tokenOf = (user: string) => readFileSync(join(directory, `${user}.token`), 'utf8').trim();
const pass = (line: string) => console.log(`PASS  ${line}`);

interface ToolResult {
  isError?: boolean | undefined;
  content: unknown;
  structuredContent?: unknown;
}
interface SaveResult {
  project_id: string;
  project_revision: number;
  replayed: boolean;
}

/** Status and challenge of the last HTTP answer, which the MCP client does not expose. */
let last = { status: 0, challenge: '' };
const recordingFetch = async (input: string | URL, init?: RequestInit) => {
  const response = await fetch(input, { ...init, redirect: 'error' });
  last = { status: response.status, challenge: response.headers.get('www-authenticate') ?? '' };
  return response;
};

async function connect(user: string): Promise<Client> {
  const client = new Client({ name: 'lab-live-check', version: '0.1.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(url, {
      fetch: recordingFetch,
      requestInit: { headers: { Authorization: `Bearer ${tokenOf(user)}` } },
    }),
  );
  return client;
}

function succeed<T>(result: ToolResult): T {
  assert.ok(!result.isError, 'the tool returned an error');
  return result.structuredContent as T;
}

const limits = { width_lt_mm: 1800, price_lt_minor: 400_000, currency: 'USD' };
const save = (key: string, projectId?: string) => ({
  name: 'save_to_project',
  arguments: {
    product_id: 'prd_sb_002',
    quantity: 1,
    note: 'Live check note',
    idempotency_key: key,
    ...(projectId !== undefined && { project_id: projectId }),
  },
});

async function reads(client: Client): Promise<void> {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 4);
  pass(`protocol ${client.getNegotiatedProtocolVersion()}; tools: ${tools.map((tool) => tool.name).join(', ')}`);
  const search = { category: 'sideboard', material: 'walnut', ...limits, availability: 'in_stock', limit: 5 };
  const found = succeed<{ items: { id: string }[] }>(
    await client.callTool({ name: 'search_catalog', arguments: search }),
  );
  assert.deepEqual(
    found.items.map((item) => item.id),
    ['prd_sb_001', 'prd_sb_002'],
  );
  succeed(await client.callTool({ name: 'get_product', arguments: { product_id: 'prd_sb_002' } }));
  succeed(
    await client.callTool({
      name: 'compare_items',
      arguments: { product_ids: ['prd_sb_002', 'prd_sb_003', 'prd_sb_004'], ...limits },
    }),
  );
  pass('search (2 matches), details and comparison');
}

/** Status and challenge for one raw request, so that a client library cannot hide or retry a refusal. */
async function refused(title: string, authorization: string | undefined): Promise<void> {
  const response = await recordingFetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization !== undefined && { authorization }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  await response.body?.cancel();
  assert.equal(last.status, 401, title);
  assert.match(last.challenge, /scope="catalog:read projects:write"/);
  pass(`${title}: 401`);
}

if (phase === 'writer') {
  const client = await connect(name);
  await reads(client);
  const key = extra ?? `live-${randomUUID()}`;
  const first = succeed<SaveResult>(await client.callTool(save(key)));
  const again = succeed<SaveResult>(await client.callTool(save(key)));
  assert.deepEqual([first.replayed, again.replayed], [false, true]);
  assert.equal(again.project_revision, first.project_revision);
  pass(`save at revision ${first.project_revision}; the same save again changes nothing. Key: ${key}`);
  await client.close();
} else if (phase === 'replay' && extra !== undefined) {
  const client = await connect(name);
  const again = succeed<SaveResult>(await client.callTool(save(extra)));
  assert.equal(again.replayed, true);
  pass(`the earlier save is still stored, at revision ${again.project_revision}`);
  await client.close();
} else if (phase === 'reader') {
  const client = await connect(name);
  await reads(client);
  await assert.rejects(client.callTool(save(`live-${randomUUID()}`)));
  assert.equal(last.status, 403);
  assert.match(last.challenge, /error="insufficient_scope"/);
  assert.match(last.challenge, /projects:write/);
  pass('save without projects:write: 403 insufficient_scope');
  await client.close();
} else if (phase === 'other-user' && extra !== undefined) {
  const owner = await connect(extra);
  const { project_id: ownersProject } = succeed<SaveResult>(await owner.callTool(save(`live-${randomUUID()}`)));
  await owner.close();
  const client = await connect(name);
  const denied: ToolResult = await client.callTool(save(`live-${randomUUID()}`, ownersProject));
  assert.equal(denied.isError, true);
  assert.match(JSON.stringify(denied.content), /PROJECT_NOT_FOUND/);
  pass("save to another user's project: PROJECT_NOT_FOUND");
  const own = succeed<SaveResult>(await client.callTool(save(`live-${randomUUID()}`)));
  assert.notEqual(own.project_id, ownersProject);
  pass(`save to the own project, at revision ${own.project_revision}`);
  await client.close();
} else if (phase === 'rejected') {
  await refused('no token', undefined);
  const [header, payload = '', signature] = tokenOf(name).split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, unknown>;
  const changed = Buffer.from(JSON.stringify({ ...claims, sub: 'someone-else' })).toString('base64url');
  await refused('changed token', `Bearer ${[header, changed, signature].join('.')}`);
  const stored = JSON.parse(readFileSync(join(directory, `${name}.json`), 'utf8')) as { id_token?: string };
  if (stored.id_token === undefined) console.log('SKIP  no ID token is stored; sign in with the openid scope');
  else await refused('ID token', `Bearer ${stored.id_token}`);
} else {
  console.error('Usage: live-check writer|replay|reader|other-user|rejected <name> [key or owner name]');
  process.exit(2);
}
