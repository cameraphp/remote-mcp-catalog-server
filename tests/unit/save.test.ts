import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadCatalogFixture } from '../../apps/mock-backend/fixtures.ts';
import { DomainError } from '../../packages/contracts/errors.ts';
import { saveInputSchema, type SaveInput } from '../../packages/contracts/tools.ts';
import { designerA, designerB, openStore, tempDbPath } from '../support/store.ts';

const isCode = (code: string) => (error: unknown) => error instanceof DomainError && error.code === code;

const save = (input: Partial<SaveInput>): SaveInput =>
  saveInputSchema.parse({ product_id: 'prd_sb_001', quantity: 1, idempotency_key: 'key-00000001', ...input });

test('R-SAVE-1 saving sets the quantity and returns the committed totals', (t) => {
  const store = openStore(t);
  const project_id = 'prj_a_studio';
  store.save(designerA, save({ project_id, quantity: 3 }));
  store.save(designerA, save({ project_id, product_id: 'prd_ch_002', quantity: 4, idempotency_key: 'key-00000002' }));
  const { receipt, replayed } = store.save(
    designerA,
    save({ project_id, quantity: 2, idempotency_key: 'key-00000003' }),
  );

  assert.equal(replayed, false);
  assert.equal(receipt.saved_line.quantity, 2);
  assert.equal(receipt.saved_line.line_total_minor, 2 * 289000);
  assert.equal(receipt.item_count, 2);
  assert.equal(receipt.subtotal_minor, 2 * 289000 + 4 * 32000);
  assert.equal(receipt.project_revision, 3);
});

test('R-SAVE-1 sold, reserved and unknown pieces are rejected without any write', (t) => {
  const store = openStore(t);
  assert.throws(() => store.save(designerA, save({ product_id: 'prd_sb_006' })), isCode('PRODUCT_NOT_SAVEABLE'));
  assert.throws(() => store.save(designerA, save({ product_id: 'prd_sb_009' })), isCode('PRODUCT_NOT_SAVEABLE'));
  assert.throws(() => store.save(designerA, save({ product_id: 'prd_zz_999' })), isCode('PRODUCT_NOT_FOUND'));
  const view = store.readProject(designerA, undefined);
  assert.deepEqual([view.revision, view.lines.length, view.audit_event_count], [0, 0, 0]);
});

test('R-SAVE-2 an omitted project uses each principal’s own default project', (t) => {
  const store = openStore(t);
  // Same key and payload from two principals: isolated, neither is a replay of the other.
  const a = store.save(designerA, save({}));
  const b = store.save(designerB, save({}));
  assert.equal(a.receipt.project_id, 'prj_a_living_room');
  assert.equal(b.receipt.project_id, 'prj_b_loft');
  assert.deepEqual([a.replayed, b.replayed], [false, false]);
  assert.equal(store.readProject(designerA, 'prj_a_studio').lines.length, 0);
});

test('R-SAVE-2 a principal without projects gets PROJECT_NOT_FOUND', (t) => {
  const stranger = { ...designerA, sub: 'nobody' };
  assert.throws(() => openStore(t).save(stranger, save({})), isCode('PROJECT_NOT_FOUND'));
});

test('R-SAVE-3 another user’s project looks exactly like a missing one', (t) => {
  const store = openStore(t);
  const failure = (project_id: string): unknown => {
    try {
      store.save(designerA, save({ project_id }));
    } catch (error) {
      return error;
    }
    return undefined;
  };
  const foreign = failure('prj_b_loft');
  const missing = failure('prj_missing');
  assert.ok(foreign instanceof DomainError && missing instanceof DomainError);
  assert.equal(foreign.code, 'PROJECT_NOT_FOUND');
  assert.deepEqual([foreign.message, foreign.guidance], [missing.message, missing.guidance]);
  assert.throws(() => store.readProject(designerA, 'prj_b_loft'), isCode('PROJECT_NOT_FOUND'));
});

test('R-SAVE-4 the same key and payload replays the receipt without a second mutation', (t) => {
  const store = openStore(t);
  const first = store.save(designerA, save({ quantity: 2, note: 'north wall' }));
  const again = store.save(designerA, save({ quantity: 2, note: 'north wall' }));
  assert.equal(again.replayed, true);
  assert.deepEqual(again.receipt, first.receipt);
  const view = store.readProject(designerA, undefined);
  assert.deepEqual([view.revision, view.audit_event_count], [1, 1]);
});

test('R-SAVE-4 the hash covers the resolved project, so omitted and explicit default IDs match', (t) => {
  const store = openStore(t);
  store.save(designerA, save({}));
  assert.equal(store.save(designerA, save({ project_id: 'prj_a_living_room' })).replayed, true);
  // The key is scoped to one project: the same key in another project is a separate save.
  assert.equal(store.save(designerA, save({ project_id: 'prj_a_studio' })).replayed, false);
});

test('R-SAVE-4 the same key with a changed payload conflicts and changes nothing', (t) => {
  const store = openStore(t);
  store.save(designerA, save({ quantity: 1 }));
  for (const change of [{ quantity: 2 }, { note: 'changed' }, { note: '' }, { product_id: 'prd_sb_002' }]) {
    assert.throws(() => store.save(designerA, save(change)), isCode('IDEMPOTENCY_CONFLICT'), JSON.stringify(change));
  }
  const view = store.readProject(designerA, undefined);
  assert.deepEqual([view.revision, view.lines.length, view.lines[0]?.quantity], [1, 1, 1]);
});

test('R-SAVE-1 an omitted note keeps the current note and an empty one clears it', (t) => {
  const store = openStore(t);
  const note = (input: Partial<SaveInput>) => store.save(designerA, save(input)).receipt.saved_line.note;
  assert.equal(note({ note: 'by the window' }), 'by the window');
  assert.equal(note({ quantity: 2, idempotency_key: 'key-00000002' }), 'by the window');
  assert.equal(note({ quantity: 2, note: '', idempotency_key: 'key-00000003' }), null);
});

test('R-SAVE-6 data and receipts survive reopening the database', (t) => {
  const path = tempDbPath(t);
  const cursorSecret = 'c'.repeat(32);
  const before = openStore(t, { path, cursorSecret });
  const saved = before.save(designerA, save({ quantity: 2 }));
  before.close();

  const after = openStore(t, { path, cursorSecret });
  assert.equal(after.readProject(designerA, undefined).lines[0]?.quantity, 2);
  const replay = after.save(designerA, save({ quantity: 2 }));
  assert.deepEqual([replay.replayed, replay.receipt], [true, saved.receipt]);
});

test('R-SAVE-5 a held write lock gives a bounded, retryable BACKEND_BUSY and no partial state', (t) => {
  const path = tempDbPath(t);
  const store = openStore(t, { path, busyTimeoutMs: 50 });
  const other = openStore(t, { path, busyTimeoutMs: 50 });
  other.transaction(() => {
    assert.throws(
      () => store.save(designerA, save({})),
      (error: unknown) => error instanceof DomainError && error.code === 'BACKEND_BUSY' && error.retryable,
    );
  });
  assert.equal(store.readProject(designerA, undefined).revision, 0);
  assert.equal(store.save(designerA, save({})).replayed, false);
});

test('R-SAVE-5 a failure inside the transaction rolls everything back', (t) => {
  const store = openStore(t);
  assert.throws(() =>
    store.transaction(() => {
      store.applySave(designerA, save({}));
      throw new Error('simulated crash before commit');
    }),
  );
  const view = store.readProject(designerA, undefined);
  assert.deepEqual([view.revision, view.lines.length, view.audit_event_count], [0, 0, 0]);
  assert.equal(store.save(designerA, save({})).replayed, false);
});

test('R-SAVE-1 quantity, note and key bounds, and ownership fields, are rejected by the schema', () => {
  const base = { product_id: 'prd_sb_001', quantity: 1, idempotency_key: 'key-00000001' };
  const invalid: unknown[] = [
    { ...base, quantity: 0 },
    { ...base, quantity: 11 },
    { ...base, quantity: 1.5 },
    { ...base, note: 'x'.repeat(281) },
    { ...base, idempotency_key: 'short' },
    { product_id: 'prd_sb_001', quantity: 1 },
    { ...base, user_id: 'designer-b' },
    { ...base, tenant: 'other' },
  ];
  for (const input of invalid) assert.equal(saveInputSchema.safeParse(input).success, false, JSON.stringify(input));
});

test('R-SAVE-4 a retry still replays after the piece was sold, while a new save is refused', (t) => {
  const path = tempDbPath(t);
  const before = openStore(t, { path });
  const saved = before.save(designerA, save({}));
  before.close();

  const products = loadCatalogFixture().map((product) =>
    product.id === 'prd_sb_001' ? { ...product, stock_state: 'sold' as const, price_minor: 1 } : product,
  );
  const after = openStore(t, { path, products });
  assert.deepEqual(after.save(designerA, save({})), { ...saved, replayed: true });
  const newKey = save({ idempotency_key: 'key-00000002' });
  assert.throws(() => after.save(designerA, newKey), isCode('PRODUCT_NOT_SAVEABLE'));
});
