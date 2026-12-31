import assert from 'node:assert/strict';
import { test } from 'node:test';
import { internalHeaders, startLab, structured } from '../support/lab.ts';

const saveCall = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: {
    name: 'save_to_project',
    arguments: { product_id: 'prd_sb_001', quantity: 1, idempotency_key: 'security-key-1' },
  },
};

test('local bearer access', async (t) => {
  const lab = await startLab(t);
  const post = (headers: Record<string, string>, body: unknown = saveCall) =>
    fetch(`${lab.gateway.url}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        ...headers,
      },
      body: JSON.stringify(body),
    });

  await t.test('R-AUTH-3 missing, malformed and unknown tokens get 401', async () => {
    const attempts: Record<string, string>[] = [
      {},
      { authorization: 'Bearer' },
      { authorization: 'Basic abc' },
      { authorization: 'Bearer wrong-token' },
    ];
    for (const headers of attempts) {
      const response = await post(headers);
      assert.equal(response.status, 401, JSON.stringify(headers));
      const challenge = response.headers.get('www-authenticate') ?? '';
      assert.match(challenge, /^Bearer /);
      assert.match(challenge, /scope="catalog:read projects:write"/, 'sign-in must request every tool scope');
    }
  });

  await t.test('R-AUTH-3 a read token can search but not save, and the denied save changes nothing', async () => {
    const reader = await lab.connect(lab.tokens.readerA);
    structured(await reader.callTool({ name: 'search_catalog', arguments: {} }));

    const denied = await post({ authorization: `Bearer ${lab.tokens.readerA}` });
    assert.equal(denied.status, 403);
    const challenge = denied.headers.get('www-authenticate') ?? '';
    assert.match(challenge, /error="insufficient_scope"/);
    assert.match(challenge, /scope="catalog:read projects:write"/);

    const view = await lab.readProject('designer-a');
    assert.deepEqual([view.revision, view.lines.length, view.audit_event_count], [0, 0, 0]);
  });

  await t.test('R-ARCH-2 the backend refuses callers without the service credential or a principal', async () => {
    const call = (headers: Record<string, string>) =>
      fetch(`${lab.backend.url}/internal/projects/default`, { headers }).then((response) => response.status);
    const valid = internalHeaders(lab.serviceCredential, 'designer-a', ['projects:read']);
    assert.equal(await call(valid), 200);
    assert.equal(await call({ ...valid, authorization: '' }), 401);
    assert.equal(await call({ ...valid, authorization: `Bearer ${lab.tokens.writerA}` }), 401);
    assert.equal(await call({ authorization: valid.authorization ?? '' }), 401);
  });

  await t.test('R-AUTH-5 the backend enforces scopes too', async () => {
    const headers = internalHeaders(lab.serviceCredential, 'designer-a', ['catalog:read']);
    assert.equal((await fetch(`${lab.backend.url}/internal/projects/default`, { headers })).status, 403);
    const save = await fetch(`${lab.backend.url}/internal/projects/save`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(saveCall.params.arguments),
    });
    assert.equal(save.status, 403);
  });
});
