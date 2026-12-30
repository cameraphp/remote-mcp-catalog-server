import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { flag, required } from '../packages/runtime/env.ts';

/**
 * Read-only check of an approved public endpoint, prepared for Milestone C. Run it from outside the hosting machine.
 * It makes real MCP requests and prints a redacted JSON record. The access token is read from a file, never from an
 * argument, and is never printed.
 */
const { env } = process;
const url = new URL(required(env, 'REMOTE_MCP_URL'));
const isLoopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
// Loopback is only for testing this script; such a run is labelled and is not remote evidence.
assert.ok(url.protocol === 'https:' || (isLoopback && flag(env, 'SMOKE_ALLOW_LOOPBACK', false)), 'https is required');
const token = readFileSync(required(env, 'REMOTE_MCP_TOKEN_FILE'), 'utf8').trim();

const anonymous = await fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  redirect: 'error',
});
await anonymous.body?.cancel();
assert.equal(anonymous.status, 401, 'an anonymous request must be refused');
const metadataUrl = /resource_metadata="([^"]+)"/.exec(anonymous.headers.get('www-authenticate') ?? '')?.[1];
if (!isLoopback) {
  assert.ok(metadataUrl, 'the challenge must point to the resource metadata');
  const metadata = (await (await fetch(metadataUrl, { redirect: 'error' })).json()) as { resource?: string };
  assert.equal(metadata.resource, url.href, 'the advertised resource must be this exact URL');
}

const client = new Client({ name: 'lab-remote-smoke', version: '0.1.0' }, { versionNegotiation: { mode: 'auto' } });
await client.connect(
  new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
);
const { tools } = await client.listTools();
const search = await client.callTool({
  name: 'search_catalog',
  arguments: { category: 'sideboard', material: 'walnut', width_lt_mm: 1800, price_lt_minor: 400_000 },
});
assert.ok(!search.isError, 'the search failed');
console.log(
  JSON.stringify(
    {
      checked_at: new Date().toISOString(),
      evidence: isLoopback ? 'loopback test of this script, not remote evidence' : 'public endpoint',
      endpoint: url.href,
      protocol: client.getNegotiatedProtocolVersion(),
      anonymous_status: anonymous.status,
      resource_metadata: metadataUrl ?? null,
      tools: tools.map((tool) => tool.name),
      search_matches: (search.structuredContent as { total_matches: number }).total_matches,
    },
    null,
    2,
  ),
);
await client.close();
