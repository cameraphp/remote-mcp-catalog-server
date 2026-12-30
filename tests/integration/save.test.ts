import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { startLab, startService, structured, toolError } from '../support/lab.ts';

const sideboard = { product_id: 'prd_sb_001', quantity: 2, idempotency_key: 'integration-key-1' };

test('saving through MCP', async (t) => {
  const lab = await startLab(t);
  const a = await lab.connect(lab.tokens.writerA);
  const b = await lab.connect(lab.tokens.writerB);

  await t.test('R-SAVE-2/4 an omitted project saves to the default and a retry replays', async () => {
    const first = structured(await a.callTool({ name: 'save_to_project', arguments: sideboard }));
    assert.equal(first.project_id, 'prj_a_living_room');
    assert.deepEqual([first.used_default_project, first.replayed, first.subtotal_minor], [true, false, 578000]);
    const retry = structured(await a.callTool({ name: 'save_to_project', arguments: sideboard }));
    assert.deepEqual({ ...retry, replayed: false }, first);
    assert.equal(retry.replayed, true);
    assert.equal((await lab.readProject('designer-a')).audit_event_count, 1);
  });

  await t.test('R-SAVE-4 a changed payload with the same key conflicts', async () => {
    const result = await a.callTool({ name: 'save_to_project', arguments: { ...sideboard, quantity: 3 } });
    assert.equal(toolError(result).code, 'IDEMPOTENCY_CONFLICT');
  });

  await t.test('R-SAVE-3 principals are isolated, with and without an explicit project', async () => {
    const foreign = await b.callTool({
      name: 'save_to_project',
      arguments: { ...sideboard, project_id: 'prj_a_living_room' },
    });
    const missing = await b.callTool({ name: 'save_to_project', arguments: { ...sideboard, project_id: 'prj_nope' } });
    assert.equal(toolError(foreign).code, 'PROJECT_NOT_FOUND');
    assert.deepEqual(toolError(foreign), toolError(missing));
    // The key and payload of designer-a are new for designer-b.
    const own = structured(await b.callTool({ name: 'save_to_project', arguments: sideboard }));
    assert.deepEqual([own.project_id, own.replayed], ['prj_b_loft', false]);
  });

  await t.test('R-SAVE-4 concurrent identical saves produce one mutation', async () => {
    const args = { project_id: 'prj_a_studio', product_id: 'prd_ch_002', quantity: 4, idempotency_key: 'concurrent-1' };
    const results = await Promise.all(
      Array.from({ length: 12 }, () => a.callTool({ name: 'save_to_project', arguments: args })),
    );
    const outcomes = results.map((result) => structured(result).replayed);
    assert.equal(outcomes.filter((replayed) => replayed === false).length, 1);
    const view = await lab.readProject('designer-a', 'prj_a_studio');
    assert.deepEqual([view.revision, view.audit_event_count, view.lines[0]?.quantity], [1, 1, 4]);
  });

  await t.test('R-ARCH-2 identity arguments are rejected and identity headers are ignored', async () => {
    const withArgument = await a.callTool({
      name: 'save_to_project',
      arguments: { ...sideboard, user_id: 'designer-b', idempotency_key: 'spoof-key-1' },
    });
    assert.equal(withArgument.isError, true);

    const forged = Buffer.from(JSON.stringify({ iss: 'urn:lab:local', sub: 'designer-b', scopes: [] })).toString(
      'base64url',
    );
    const spoofing = await lab.connect(lab.tokens.writerA, { 'x-lab-principal': forged, 'x-user-id': 'designer-b' });
    const result = structured(
      await spoofing.callTool({ name: 'save_to_project', arguments: { ...sideboard, idempotency_key: 'spoof-key-2' } }),
    );
    assert.equal(result.project_id, 'prj_a_living_room');
  });
});

test('R-SAVE-6 a save survives a backend restart and still replays', async (t) => {
  const lab = await startLab(t);
  const client = await lab.connect(lab.tokens.writerA);
  const first = structured(await client.callTool({ name: 'save_to_project', arguments: sideboard }));
  assert.equal(await lab.backend.stop(), 0);

  const restarted = await startService('apps/mock-backend/main.ts', {
    ...lab.backendEnv,
    PORT: String(lab.backend.port),
  });
  t.after(() => restarted.stop());
  const replay = structured(await client.callTool({ name: 'save_to_project', arguments: sideboard }));
  assert.deepEqual(replay, { ...first, replayed: true });
  assert.equal((await lab.readProject('designer-a')).audit_event_count, 1);
});

test('R-SAVE-6 an acknowledgement lost after commit is recovered with the same key', async (t) => {
  let dropNextSave = true;
  const lab = await startLab(t, {
    // Forwards everything, but cuts the connection once after the backend has answered a save.
    wrapBackend: async (backendUrl) => {
      const proxy = createServer((req, res) => {
        const upstream = request(
          new URL(req.url ?? '/', backendUrl),
          { method: req.method, headers: req.headers },
          (reply) => {
            if (dropNextSave && req.url === '/internal/projects/save') {
              dropNextSave = false;
              reply.resume().on('end', () => req.socket.destroy());
              return;
            }
            res.writeHead(reply.statusCode ?? 502, reply.headers);
            reply.pipe(res);
          },
        );
        upstream.on('error', () => req.socket.destroy());
        req.pipe(upstream);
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

  const lost = toolError(await client.callTool({ name: 'save_to_project', arguments: sideboard }));
  assert.deepEqual([lost.code, lost.retryable], ['BACKEND_UNAVAILABLE', true]);
  assert.match(lost.guidance, /same idempotency_key/);
  assert.equal((await lab.readProject('designer-a')).revision, 1, 'the save was committed');

  const retry = structured(await client.callTool({ name: 'save_to_project', arguments: sideboard }));
  assert.equal(retry.replayed, true);
  assert.equal((await lab.readProject('designer-a')).audit_event_count, 1);
});
