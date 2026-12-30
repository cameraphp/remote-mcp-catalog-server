import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { required } from '../packages/runtime/env.ts';

/**
 * Walks through the designer workflow with a real MCP client and checks every step.
 *   demo-client [workflow] [key]    search, detail, compare, save, replay, denials
 *   demo-client replay <key>        the same save again, for example after a backend restart
 *   demo-client backend-down        the failure a caller sees while the backend is stopped
 */
const [phase = 'workflow', key = `demo-${randomUUID()}`] = process.argv.slice(2);
const url = new URL(required(process.env, 'MCP_URL'));

interface ToolResult {
  isError?: boolean | undefined;
  content: unknown;
  structuredContent?: unknown;
}

async function connect(tokenName: string): Promise<Client> {
  const client = new Client({ name: 'lab-demo', version: '0.1.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${required(process.env, tokenName)}` } },
    }),
  );
  return client;
}

const text = (result: ToolResult) => (result.content as { text: string }[]).map((block) => block.text).join('\n');

function show(title: string, body: string): void {
  console.log(`\n== ${title}\n${body}`);
}

function succeed<T>(title: string, result: ToolResult): T {
  assert.ok(!result.isError, text(result));
  show(title, text(result));
  return result.structuredContent as T;
}

function fail(title: string, result: ToolResult, code: string): void {
  assert.equal(result.isError, true);
  assert.equal((JSON.parse(text(result)) as { error: { code: string } }).error.code, code);
  show(title, text(result));
}

const limits = { width_lt_mm: 1800, price_lt_minor: 400_000, currency: 'USD' };
const search = { category: 'sideboard', material: 'walnut', ...limits, availability: 'in_stock', limit: 5 };
const save = { product_id: 'prd_sb_002', quantity: 1, note: 'Demo note', idempotency_key: key };

const writer = await connect('TOKEN_WRITER_A');

if (phase === 'backend-down') {
  const result = await writer.callTool({ name: 'search_catalog', arguments: search });
  fail('Search while the backend is stopped', result, 'BACKEND_UNAVAILABLE');
} else if (phase === 'replay') {
  const result = await writer.callTool({ name: 'save_to_project', arguments: save });
  const replay = succeed<{ replayed: boolean }>('The same save, repeated', result);
  assert.equal(replay.replayed, true);
} else if (phase === 'workflow') {
  const { tools } = await writer.listTools();
  assert.equal(tools.length, 4);
  show(`Connected with protocol ${writer.getNegotiatedProtocolVersion()}`, tools.map((tool) => tool.name).join('\n'));

  const found = succeed<{ items: { id: string }[] }>(
    '"A walnut sideboard under 180 cm wide for under $4,000"',
    await writer.callTool({ name: 'search_catalog', arguments: search }),
  );
  assert.deepEqual(
    found.items.map((item) => item.id),
    ['prd_sb_001', 'prd_sb_002'],
  );
  succeed('Details', await writer.callTool({ name: 'get_product', arguments: { product_id: 'prd_sb_002' } }));
  succeed(
    'Comparison with pieces at exactly 180 cm and exactly $4,000',
    await writer.callTool({
      name: 'compare_items',
      arguments: { product_ids: ['prd_sb_002', 'prd_sb_003', 'prd_sb_004'], ...limits },
    }),
  );

  const first = succeed<{ replayed: boolean; project_revision: number }>(
    'Save to the default project',
    await writer.callTool({ name: 'save_to_project', arguments: save }),
  );
  assert.equal(first.replayed, false);
  const retry = succeed<typeof first>(
    'Retry with the same key',
    await writer.callTool({ name: 'save_to_project', arguments: save }),
  );
  assert.deepEqual([retry.replayed, retry.project_revision], [true, first.project_revision]);
  fail(
    'Same key, different quantity',
    await writer.callTool({ name: 'save_to_project', arguments: { ...save, quantity: 2 } }),
    'IDEMPOTENCY_CONFLICT',
  );

  const other = await connect('TOKEN_WRITER_B');
  fail(
    "Another user tries this user's project",
    await other.callTool({ name: 'save_to_project', arguments: { ...save, project_id: 'prj_a_living_room' } }),
    'PROJECT_NOT_FOUND',
  );
  await other.close();

  const reader = await connect('TOKEN_READER_A');
  await assert.rejects(reader.callTool({ name: 'save_to_project', arguments: save }), /scope|403/i);
  show('Save with a read-only token', 'Refused for insufficient scope before the tool ran.');
  await reader.close();
} else {
  throw new Error(`unknown phase "${phase}"`);
}

await writer.close();
console.log(`\nAll checks of phase "${phase}" passed.`);
