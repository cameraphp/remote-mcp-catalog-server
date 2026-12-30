import assert from 'node:assert/strict';
import { createServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { startLab, structured, toolError, type Lab } from '../support/lab.ts';

const ORIGIN = 'https://assistant.example.test';
const listTools = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

/** node:http instead of fetch, because fetch does not allow setting Host. */
function send(
  lab: Lab,
  options: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      `${lab.gateway.url}${options.path ?? '/mcp'}`,
      { method: options.method ?? 'POST', headers: options.headers ?? {} },
      (res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

const legacyHeaders = (lab: Lab, extra: Record<string, string> = {}) => ({
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  'mcp-protocol-version': '2025-11-25',
  authorization: `Bearer ${lab.tokens.writerA}`,
  ...extra,
});

async function fakeBackend(t: TestContext, respond: 'never' | 'garbage'): Promise<string> {
  const server = createServer((_req, res) => {
    if (respond === 'garbage') res.end('<html>secret-internal-detail</html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test('HTTP hardening', async (t) => {
  const lab = await startLab(t, { gatewayEnv: { ALLOWED_ORIGINS: ORIGIN } });
  const body = JSON.stringify(listTools);

  await t.test('R-SEC-1 unknown Host values are refused on every route', async () => {
    for (const path of ['/mcp', '/healthz']) {
      const response = await send(lab, {
        path,
        method: path === '/mcp' ? 'POST' : 'GET',
        headers: legacyHeaders(lab, { host: 'evil.example.test' }),
      });
      assert.equal(response.status, 403, path);
    }
  });

  await t.test('R-SEC-1 Origin must match the allowlist exactly when present', async () => {
    assert.equal((await send(lab, { headers: legacyHeaders(lab), body })).status, 200, 'no Origin');
    const allowed = await send(lab, { headers: legacyHeaders(lab, { origin: ORIGIN }), body });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers['access-control-allow-origin'], ORIGIN);
    assert.equal(allowed.headers['access-control-allow-credentials'], undefined);
    for (const origin of ['https://evil.example.test', `http://assistant.example.test`, `${ORIGIN}:8443`, 'null']) {
      const response = await send(lab, { headers: legacyHeaders(lab, { origin }), body });
      assert.equal(response.status, 403, origin);
      assert.equal(response.headers['access-control-allow-origin'], undefined, origin);
    }
  });

  await t.test('R-SEC-1 preflight is answered only for allowed origins', async () => {
    const preflight = (origin: string) =>
      send(lab, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } });
    const allowed = await preflight(ORIGIN);
    assert.equal(allowed.status, 204);
    assert.match(String(allowed.headers['access-control-allow-headers']), /authorization/i);
    assert.equal((await preflight('https://evil.example.test')).status, 403);
  });

  await t.test('R-SEC-2 oversized and malformed bodies are refused cleanly', async () => {
    const big = JSON.stringify({ ...listTools, params: { padding: 'x'.repeat(70_000) } });
    assert.equal((await send(lab, { headers: legacyHeaders(lab), body: big })).status, 413);
    const malformed = await send(lab, { headers: legacyHeaders(lab), body: '{"jsonrpc":' });
    assert.equal(malformed.status, 400);
    assert.doesNotMatch(malformed.body, /at .*\.(ts|js)|node_modules/);
  });

  await t.test('R-MCP-2 GET and DELETE are 405 and unknown methods are protocol errors', async () => {
    assert.equal((await send(lab, { method: 'GET', headers: legacyHeaders(lab) })).status, 405);
    assert.equal((await send(lab, { method: 'DELETE', headers: legacyHeaders(lab) })).status, 405);
    const unknown = await send(lab, {
      headers: legacyHeaders(lab),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'no/such/method', params: {} }),
    });
    assert.match(unknown.body, /-32601/);
  });

  await t.test('R-MCP-2 a modern request whose headers disagree with its body is refused', async () => {
    const modern = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'search_catalog',
        arguments: {},
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    };
    const call = (name: string) =>
      send(lab, {
        headers: legacyHeaders(lab, {
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': 'tools/call',
          'mcp-name': name,
        }),
        body: JSON.stringify(modern),
      });
    assert.equal((await call('search_catalog')).status, 200);
    const mismatch = await call('get_product');
    assert.equal(mismatch.status, 400);
    assert.match(mismatch.body, /-32020/);
  });

  await t.test('R-SEC-2 a client that disconnects mid-request does not hurt the server', async () => {
    await new Promise<void>((resolve) => {
      const socket = connect(lab.gateway.port, '127.0.0.1', () => {
        socket.write('POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n');
        socket.write(`Authorization: Bearer ${lab.tokens.writerA}\r\nContent-Length: 500\r\n\r\n{"json`, () => {
          socket.destroy();
          resolve();
        });
      });
    });
    assert.equal((await send(lab, { headers: legacyHeaders(lab), body })).status, 200);
  });

  await t.test('R-SEC-3 logs hold no tokens, credentials, notes or raw principals', async () => {
    const client = await lab.connect(lab.tokens.writerA);
    structured(
      await client.callTool({
        name: 'save_to_project',
        arguments: {
          product_id: 'prd_sb_001',
          quantity: 1,
          note: 'private-note-text',
          idempotency_key: 'log-check-key-1',
        },
      }),
    );
    await client.callTool({ name: 'search_catalog', arguments: { query: 'private-query-text' } });
    const logs = lab.gateway.logs() + lab.backend.logs();
    assert.match(logs, /"tool":"save_to_project","outcome":"ok"/);
    assert.match(logs, /"principal":"[0-9a-f]{12}"/);
    const forbidden = [
      ...Object.values(lab.tokens),
      lab.serviceCredential,
      lab.backendEnv.CURSOR_SECRET ?? '',
      'private-note-text',
      'private-query-text',
      'log-check-key-1',
      'designer-a',
      'Bearer ',
    ];
    for (const value of forbidden) assert.ok(value !== '' && !logs.includes(value), value.slice(0, 12));
  });
});

test('R-ARCH-3 the caller token never reaches the backend', async (t) => {
  const seen: string[] = [];
  const lab = await startLab(t, {
    wrapBackend: async (backendUrl) => {
      const proxy = createServer((req, res) => {
        seen.push(JSON.stringify(req.headers));
        req.pipe(
          httpRequest(new URL(req.url ?? '/', backendUrl), { method: req.method, headers: req.headers }, (reply) => {
            res.writeHead(reply.statusCode ?? 502, reply.headers);
            reply.pipe(res);
          }),
        );
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      t.after(() => {
        proxy.closeAllConnections();
        proxy.close();
      });
      return `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    },
  });
  const client = await lab.connect(lab.tokens.writerA);
  structured(await client.callTool({ name: 'search_catalog', arguments: {} }));
  assert.equal(seen.length, 1);
  assert.ok(seen[0]?.includes(lab.serviceCredential));
  assert.ok(!seen[0]?.includes(lab.tokens.writerA));
});

test('R-SEC-2 rate limits apply per principal and per address', async (t) => {
  const body = JSON.stringify(listTools);
  await Promise.all([
    t.test('per principal', async (st) => {
      const lab = await startLab(st, { gatewayEnv: { RATE_LIMIT_PER_PRINCIPAL: '3' } });
      const statuses: number[] = [];
      for (let i = 0; i < 4; i += 1) statuses.push((await send(lab, { headers: legacyHeaders(lab), body })).status);
      assert.deepEqual(statuses, [200, 200, 200, 429]);
      const limited = await send(lab, { headers: legacyHeaders(lab), body });
      assert.ok(Number(limited.headers['retry-after']) > 0);
      // The read token belongs to the same principal; the other designer is unaffected.
      const sameUser = legacyHeaders(lab, { authorization: `Bearer ${lab.tokens.readerA}` });
      const otherUser = legacyHeaders(lab, { authorization: `Bearer ${lab.tokens.writerB}` });
      assert.equal((await send(lab, { headers: sameUser, body })).status, 429);
      assert.equal((await send(lab, { headers: otherUser, body })).status, 200);
    }),
    t.test('per address, without trusting X-Forwarded-For', async (st) => {
      const lab = await startLab(st, { gatewayEnv: { RATE_LIMIT_PER_IP: '3' } });
      const statuses: number[] = [];
      for (let i = 0; i < 4; i += 1) {
        const headers = { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${i}` };
        statuses.push((await send(lab, { headers, body })).status);
      }
      assert.deepEqual(statuses, [401, 401, 401, 429]);
    }),
  ]);
});

test('R-SEC-2 a hanging or broken backend gives a bounded, sanitized failure', async (t) => {
  await Promise.all(
    (['never', 'garbage'] as const).map((behaviour) =>
      t.test(behaviour, async (st) => {
        const lab = await startLab(st, {
          gatewayEnv: { BACKEND_TIMEOUT_MS: '300' },
          wrapBackend: () => fakeBackend(st, behaviour),
        });
        const client = await lab.connect(lab.tokens.writerA);
        const started = performance.now();
        const result = await client.callTool({ name: 'search_catalog', arguments: {} });
        assert.ok(performance.now() - started < 3000);
        assert.equal(toolError(result).code, 'BACKEND_UNAVAILABLE');
        assert.doesNotMatch(JSON.stringify(result), /secret-internal-detail|127\.0\.0\.1/);
      }),
    ),
  );
});
