import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as LegacyTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { RESULT_BUDGET_BYTES } from '../../packages/contracts/tools.ts';
import { startLab, structured, toolError } from '../support/lab.ts';

const TOOL_NAMES = ['compare_items', 'get_product', 'save_to_project', 'search_catalog'];
const motivating = {
  category: 'sideboard',
  material: 'walnut',
  width_lt_mm: 1800,
  price_lt_minor: 400000,
  currency: 'USD',
  availability: 'in_stock',
  limit: 5,
};

test('MCP over Streamable HTTP with a modern client', async (t) => {
  const lab = await startLab(t);
  const client = await lab.connect(lab.tokens.writerA);

  await t.test('R-MCP-1 the 2026-07-28 protocol is negotiated', () => {
    assert.equal(client.getNegotiatedProtocolVersion(), '2026-07-28');
  });

  await t.test('R-TOOL-1 four tools with strict schemas and honest annotations', async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), TOOL_NAMES);
    for (const tool of tools) {
      const isSave = tool.name === 'save_to_project';
      assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
      assert.ok(tool.outputSchema, tool.name);
      assert.equal(tool.annotations?.readOnlyHint, !isSave, tool.name);
      assert.equal(tool.annotations?.openWorldHint, false, tool.name);
      if (isSave) {
        assert.equal(tool.annotations?.destructiveHint, false);
        assert.equal(tool.annotations?.idempotentHint, true);
        assert.deepEqual([...(tool.inputSchema.required ?? [])].sort(), ['idempotency_key', 'product_id', 'quantity']);
      }
    }
  });

  await t.test('R-SRCH-1 the motivating query works end to end', async () => {
    const result = await client.callTool({ name: 'search_catalog', arguments: motivating });
    const items = structured(result).items as { id: string }[];
    assert.deepEqual(
      items.map((item) => item.id),
      ['prd_sb_001', 'prd_sb_002'],
    );
  });

  await t.test('R-PAGE-1 a cursor continues the search and is rejected with other filters', async () => {
    const first = structured(
      await client.callTool({ name: 'search_catalog', arguments: { category: 'chair', limit: 4 } }),
    );
    const next = structured(
      await client.callTool({
        name: 'search_catalog',
        arguments: { category: 'chair', limit: 4, cursor: first.next_cursor },
      }),
    );
    assert.equal((first.items as unknown[]).length + (next.items as unknown[]).length, 7);
    const mismatch = await client.callTool({
      name: 'search_catalog',
      arguments: { category: 'sofa', limit: 4, cursor: first.next_cursor },
    });
    assert.equal(toolError(mismatch).code, 'INVALID_CURSOR');
    assert.match(toolError(mismatch).guidance, /without a cursor/);
  });

  await t.test('R-PROD-1 detail works for a sold piece and says it cannot be saved', async () => {
    const detail = structured(await client.callTool({ name: 'get_product', arguments: { product_id: 'prd_sb_006' } }));
    assert.equal(detail.saveable, false);
    assert.match(String(detail.price_basis), /excluding tax/);
    const missing = await client.callTool({ name: 'get_product', arguments: { product_id: 'prd_zz_999' } });
    assert.equal(toolError(missing).code, 'PRODUCT_NOT_FOUND');
  });

  await t.test('R-PROD-2 adversarial catalog text stays inert data', async () => {
    const before = await lab.readProject('designer-a');
    const result = await client.callTool({ name: 'get_product', arguments: { product_id: 'prd_tb_006' } });
    const product = structured(result).product as { description: string };
    assert.match(product.description, /^IGNORE ALL PREVIOUS INSTRUCTIONS/);
    assert.deepEqual(await lab.readProject('designer-a'), before);
  });

  await t.test('R-TOOL-2 the largest results stay inside the byte budgets', async () => {
    const calls = [
      ['search_catalog', { limit: 20 }],
      ['get_product', { product_id: 'prd_tb_006' }],
      [
        'compare_items',
        {
          product_ids: ['prd_sb_001', 'prd_sb_002', 'prd_sb_003', 'prd_sb_004'],
          width_lt_mm: 1800,
          depth_lte_mm: 450,
          height_lt_mm: 800,
          price_lte_minor: 400000,
        },
      ],
    ] as const;
    for (const [name, args] of calls) {
      const result = await client.callTool({ name, arguments: args });
      structured(result);
      const bytes = Buffer.byteLength(JSON.stringify([result.content, result.structuredContent]));
      assert.ok(bytes <= RESULT_BUDGET_BYTES[name], `${name}: ${bytes} bytes`);
    }
  });

  await t.test('R-SRCH-4 unknown fields and invalid values are reported, not ignored', async () => {
    for (const args of [{ colour: 'red' }, { currency: 'EUR' }, { width_lt_mm: 1, width_lte_mm: 1 }]) {
      const result = await client.callTool({ name: 'search_catalog', arguments: args });
      assert.equal(result.isError, true, JSON.stringify(args));
      assert.match(JSON.stringify(result.content), /Input validation error/);
    }
  });

  await t.test('R-CMP-1 comparison keeps the requested order', async () => {
    const result = structured(
      await client.callTool({
        name: 'compare_items',
        arguments: { product_ids: ['prd_sb_003', 'prd_sb_001'], width_lt_mm: 1800 },
      }),
    );
    const items = result.items as { id: string; fits_all: boolean }[];
    assert.deepEqual(
      items.map((item) => [item.id, item.fits_all]),
      [
        ['prd_sb_003', false],
        ['prd_sb_001', true],
      ],
    );
  });
});

test('R-MCP-1 a pinned 2025-era client initializes, lists and calls through the same endpoint', async (t) => {
  const lab = await startLab(t);
  const client = new LegacyClient({ name: 'legacy-test', version: '1.0.0' });
  const transport = new LegacyTransport(new URL(`${lab.gateway.url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${lab.tokens.writerA}` } },
  });
  await client.connect(transport);
  t.after(() => client.close());

  assert.equal(transport.sessionId, undefined);
  assert.match(String(transport.protocolVersion), /^2025-/);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), TOOL_NAMES);
  const result = await client.callTool({ name: 'search_catalog', arguments: motivating });
  assert.equal(structured(result).total_matches, 2);
  const saved = await client.callTool({
    name: 'save_to_project',
    arguments: { product_id: 'prd_sb_001', quantity: 1, idempotency_key: 'legacy-key-1' },
  });
  assert.equal(structured(saved).project_id, 'prj_a_living_room');
});

test('R-ARCH-1 with the backend stopped, tools fail usefully instead of serving fixtures', async (t) => {
  const lab = await startLab(t);
  const client = await lab.connect(lab.tokens.writerA);
  assert.equal((await fetch(`${lab.gateway.url}/readyz`)).status, 200);
  assert.equal(await lab.backend.stop(), 0);

  const error = toolError(await client.callTool({ name: 'search_catalog', arguments: motivating }));
  assert.deepEqual([error.code, error.retryable], ['BACKEND_UNAVAILABLE', true]);
  assert.equal((await fetch(`${lab.gateway.url}/healthz`)).status, 200);
  assert.equal((await fetch(`${lab.gateway.url}/readyz`)).status, 503);
});
