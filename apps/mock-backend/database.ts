import { createHash } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  CURRENCY,
  LIMIT_FIELDS,
  SAVEABLE_STOCK_STATES,
  type Product,
  type Sort,
} from '../../packages/contracts/catalog.ts';
import { DomainError } from '../../packages/contracts/errors.ts';
import type { LookupOutput, Principal, ProjectView, SaveResponse } from '../../packages/contracts/internal.ts';
import {
  saveReceiptSchema,
  type SaveInput,
  type SearchInput,
  type SearchItem,
  type SearchOutput,
} from '../../packages/contracts/tools.ts';
import { decodeCursor, encodeCursor, hashFilters } from './cursor.ts';
import { catalogRevision, type ProjectSeed } from './fixtures.ts';

/** The only module that touches node:sqlite, which Node 24 still labels a release candidate. */

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    material TEXT NOT NULL,
    maker TEXT NOT NULL,
    period TEXT NOT NULL,
    country TEXT NOT NULL,
    city TEXT NOT NULL,
    name TEXT NOT NULL,
    width_mm INTEGER NOT NULL CHECK (width_mm > 0),
    depth_mm INTEGER NOT NULL CHECK (depth_mm > 0),
    height_mm INTEGER NOT NULL CHECK (height_mm > 0),
    price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
    stock_state TEXT NOT NULL,
    search_text TEXT NOT NULL,
    document TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    owner_iss TEXT NOT NULL,
    owner_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    is_default INTEGER NOT NULL CHECK (is_default IN (0, 1)),
    revision INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS one_default_project ON projects (owner_iss, owner_sub) WHERE is_default = 1;
  CREATE TABLE IF NOT EXISTS project_lines (
    project_id TEXT NOT NULL REFERENCES projects (id),
    product_id TEXT NOT NULL REFERENCES products (id),
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10),
    note TEXT,
    PRIMARY KEY (project_id, product_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS save_receipts (
    owner_iss TEXT NOT NULL,
    owner_sub TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects (id),
    idempotency_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    receipt TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (owner_iss, owner_sub, project_id, idempotency_key)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects (id),
    event TEXT NOT NULL,
    product_id TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    project_revision INTEGER NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
`;

const SORT_COLUMNS: Record<Sort, { column: 'price_minor' | 'width_mm' | 'name'; direction: 'ASC' | 'DESC' }> = {
  price_asc: { column: 'price_minor', direction: 'ASC' },
  price_desc: { column: 'price_minor', direction: 'DESC' },
  width_asc: { column: 'width_mm', direction: 'ASC' },
  name_asc: { column: 'name', direction: 'ASC' },
};

const SQLITE_BUSY = 5;

export interface StoreOptions {
  path: string;
  cursorSecret: string;
  products: readonly Product[];
  seedProjects?: readonly ProjectSeed[];
  busyTimeoutMs?: number;
}

interface ProjectRow {
  id: string;
  name: string;
  is_default: number;
  revision: number;
}

type Filters = Record<string, string | number>;

export class CatalogStore {
  readonly revision: string;
  readonly #db: DatabaseSync;
  readonly #cursorSecret: string;

  constructor(options: StoreOptions) {
    this.#cursorSecret = options.cursorSecret;
    this.revision = catalogRevision(options.products);
    this.#db = new DatabaseSync(options.path, {
      enableForeignKeyConstraints: true,
      timeout: options.busyTimeoutMs ?? 2000,
    });
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.transaction(() => {
      this.#db.exec(SCHEMA);
      this.#loadProducts(options.products);
      for (const project of options.seedProjects ?? []) this.#insertProject(project);
    });
  }

  close(): void {
    if (this.#db.isOpen) this.#db.close();
  }

  ping(): void {
    this.#db.prepare('SELECT count(*) AS n FROM products').get();
  }

  /** Runs work under a write lock. Everything commits together or not at all. */
  transaction<T>(work: () => T): T {
    try {
      this.#db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      throw toBusyError(error);
    }
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw toBusyError(error);
    }
  }

  /** Owner-run provisioning for a verified issuer + subject. Existing projects are left untouched. */
  addProject(project: ProjectSeed): void {
    this.transaction(() => this.#insertProject(project));
  }

  // ---- catalog

  search(input: SearchInput): SearchOutput {
    const { sort, limit, cursor, currency, ...rest } = input;
    const filters: Filters = {};
    for (const [name, value] of Object.entries(rest)) if (value !== undefined) filters[name] = value;
    if (Object.keys(filters).some((name) => name.startsWith('price_'))) filters.currency = currency;

    const scope = { revision: this.revision, filters: hashFilters(filters, sort) };
    const { column, direction } = SORT_COLUMNS[sort];
    const where = buildWhere(filters);
    const total = this.#count(where);

    const clauses = [...where.clauses];
    const params = [...where.params];
    if (cursor !== undefined) {
      const position = decodeCursor(this.#cursorSecret, scope, cursor);
      clauses.push(`(${column} ${direction === 'ASC' ? '>' : '<'} ? OR (${column} = ? AND id > ?))`);
      params.push(position.key, position.key, position.id);
    }
    const rows = this.#db
      .prepare(`SELECT document FROM products ${toSql(clauses)} ORDER BY ${column} ${direction}, id ASC LIMIT ?`)
      .all(...params, limit + 1) as { document: string }[];
    const products = rows.slice(0, limit).map((row) => JSON.parse(row.document) as Product);
    const last = products.at(-1);

    return {
      items: products.map(toSearchItem),
      total_matches: total,
      applied_filters: filters,
      sort,
      catalog_revision: this.revision,
      next_cursor:
        rows.length > limit && last
          ? encodeCursor(this.#cursorSecret, scope, { key: last[column], id: last.id })
          : null,
      suggestions: total === 0 ? this.#suggest(filters) : [],
      warnings: [
        ...(total === 0 ? ['No exact match. Ask the user before relaxing any filter.'] : []),
        ...(filters.availability === undefined && total > 0
          ? ['Results include every stock state; check stock_state before saving.']
          : []),
      ],
    };
  }

  /** Returns the products in the requested order; a missing ID is an error naming every missing ID. */
  lookup(productIds: readonly string[]): LookupOutput {
    const found = productIds.map((id) => ({ id, product: this.#product(id) }));
    const missing = found.filter((entry) => !entry.product).map((entry) => entry.id);
    if (missing.length > 0) throw productNotFound(missing);
    return { products: found.flatMap((entry) => entry.product ?? []), catalog_revision: this.revision };
  }

  // ---- projects

  save(principal: Principal, input: SaveInput): SaveResponse {
    return this.transaction(() => this.applySave(principal, input));
  }

  /** Must run inside transaction(). */
  applySave(principal: Principal, input: SaveInput): SaveResponse {
    const project = this.#ownedProject(principal, input.project_id);
    const requestHash = createHash('sha256')
      .update(JSON.stringify([project.id, input.product_id, input.quantity, input.note ?? null]))
      .digest('hex');

    // Checked before the product, so a retry still succeeds if the piece was sold after the save.
    const stored = this.#db
      .prepare(
        `SELECT request_hash, receipt FROM save_receipts
         WHERE owner_iss = ? AND owner_sub = ? AND project_id = ? AND idempotency_key = ?`,
      )
      .get(principal.iss, principal.sub, project.id, input.idempotency_key) as
      { request_hash: string; receipt: string } | undefined;
    if (stored) {
      if (stored.request_hash !== requestHash) {
        throw new DomainError(
          'IDEMPOTENCY_CONFLICT',
          'This idempotency_key was already used for a different save in this project.',
          'Nothing was changed. Use a new key for a new product, quantity or note.',
        );
      }
      return { receipt: saveReceiptSchema.parse(JSON.parse(stored.receipt)), replayed: true };
    }

    const product = this.#product(input.product_id);
    if (!product) throw productNotFound([input.product_id]);
    if (!SAVEABLE_STOCK_STATES.includes(product.stock_state)) {
      throw new DomainError(
        'PRODUCT_NOT_SAVEABLE',
        `This piece is ${product.stock_state} and cannot be added to a project.`,
        'Search again with availability "in_stock" or "made_to_order".',
      );
    }

    // An omitted note keeps the current one; an empty note clears it.
    this.#db
      .prepare(
        `INSERT INTO project_lines (project_id, product_id, quantity, note) VALUES (?1, ?2, ?3, nullif(?4, ''))
         ON CONFLICT (project_id, product_id) DO UPDATE SET
           quantity = excluded.quantity,
           note = CASE WHEN ?4 IS NULL THEN project_lines.note ELSE excluded.note END`,
      )
      .run(project.id, product.id, input.quantity, input.note ?? null);
    const revision = project.revision + 1;
    this.#db.prepare('UPDATE projects SET revision = ? WHERE id = ?').run(revision, project.id);

    const lines = this.#lines(project.id);
    const line = lines.find((candidate) => candidate.product_id === product.id);
    const receipt = saveReceiptSchema.parse({
      project_id: project.id,
      project_revision: revision,
      saved_line: {
        product_id: product.id,
        name: product.name,
        quantity: input.quantity,
        unit_price_minor: product.price_minor,
        line_total_minor: product.price_minor * input.quantity,
        note: line?.note ?? null,
      },
      item_count: lines.length,
      subtotal_minor: subtotal(lines),
      currency: CURRENCY,
    });

    const now = new Date().toISOString();
    this.#db
      .prepare('INSERT INTO save_receipts VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(principal.iss, principal.sub, project.id, input.idempotency_key, requestHash, JSON.stringify(receipt), now);
    this.#db
      .prepare(
        `INSERT INTO audit_events (project_id, event, product_id, quantity, project_revision, created_at)
         VALUES (?, 'line_saved', ?, ?, ?, ?)`,
      )
      .run(project.id, product.id, input.quantity, revision, now);
    return { receipt, replayed: false };
  }

  readProject(principal: Principal, projectId: string | undefined): ProjectView {
    const project = this.#ownedProject(principal, projectId);
    const lines = this.#lines(project.id);
    const audit = this.#db.prepare('SELECT count(*) AS n FROM audit_events WHERE project_id = ?').get(project.id) as {
      n: number;
    };
    return {
      project_id: project.id,
      name: project.name,
      is_default: project.is_default === 1,
      revision: project.revision,
      lines,
      subtotal_minor: subtotal(lines),
      currency: CURRENCY,
      audit_event_count: audit.n,
    };
  }

  // ---- internals

  #loadProducts(products: readonly Product[]): void {
    const known = new Set(products.map((product) => product.id));
    const stored = this.#db.prepare('SELECT id FROM products').all() as { id: string }[];
    const dropped = stored.filter((row) => !known.has(row.id)).map((row) => row.id);
    if (dropped.length > 0) {
      throw new Error(`The database holds products that the catalog fixture no longer has: ${dropped.join(', ')}`);
    }
    const upsert = this.#db.prepare(
      `INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         category = excluded.category, material = excluded.material, maker = excluded.maker,
         period = excluded.period, country = excluded.country, city = excluded.city, name = excluded.name,
         width_mm = excluded.width_mm, depth_mm = excluded.depth_mm, height_mm = excluded.height_mm,
         price_minor = excluded.price_minor, stock_state = excluded.stock_state,
         search_text = excluded.search_text, document = excluded.document`,
    );
    for (const p of products) {
      const searchText = [p.name, p.maker, p.material, p.finish, p.period, p.description].join('\n').toLowerCase();
      upsert.run(
        p.id,
        p.category,
        p.material,
        p.maker,
        p.period,
        p.country,
        p.city,
        p.name,
        p.width_mm,
        p.depth_mm,
        p.height_mm,
        p.price_minor,
        p.stock_state,
        searchText,
        JSON.stringify(p),
      );
    }
  }

  #insertProject(project: ProjectSeed): void {
    this.#db
      .prepare(
        `INSERT INTO projects (id, owner_iss, owner_sub, name, is_default) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO NOTHING`,
      )
      .run(project.id, project.ownerIss, project.ownerSub, project.name, project.isDefault ? 1 : 0);
  }

  #product(id: string): Product | undefined {
    const row = this.#db.prepare('SELECT document FROM products WHERE id = ?').get(id) as
      { document: string } | undefined;
    return row && (JSON.parse(row.document) as Product);
  }

  #ownedProject(principal: Principal, projectId: string | undefined): ProjectRow {
    const columns = 'SELECT id, name, is_default, revision FROM projects WHERE owner_iss = ? AND owner_sub = ?';
    const row = (
      projectId === undefined
        ? this.#db.prepare(`${columns} AND is_default = 1`).get(principal.iss, principal.sub)
        : this.#db.prepare(`${columns} AND id = ?`).get(principal.iss, principal.sub, projectId)
    ) as ProjectRow | undefined;
    if (row) return row;
    throw projectId === undefined
      ? new DomainError(
          'PROJECT_NOT_FOUND',
          'This account has no default project.',
          'Ask the operator to provision a project for this account.',
        )
      : new DomainError(
          'PROJECT_NOT_FOUND',
          'No project with this ID is available to this account.',
          'Omit project_id to use the default project.',
        );
  }

  #lines(projectId: string): ProjectView['lines'] {
    return this.#db
      .prepare(
        `SELECT l.product_id, l.quantity, p.price_minor AS unit_price_minor, l.note
         FROM project_lines l JOIN products p ON p.id = l.product_id
         WHERE l.project_id = ? ORDER BY l.product_id`,
      )
      .all(projectId) as ProjectView['lines'];
  }

  #count(where: { clauses: string[]; params: SQLInputValue[] }): number {
    const row = this.#db.prepare(`SELECT count(*) AS n FROM products ${toSql(where.clauses)}`).get(...where.params) as {
      n: number;
    };
    return row.n;
  }

  /** Tries dropping one filter at a time. The category is the request itself, so it is never suggested. */
  #suggest(filters: Filters): SearchOutput['suggestions'] {
    return Object.keys(filters)
      .filter((name) => name !== 'category' && name !== 'currency')
      .map((name) => {
        const others = Object.fromEntries(Object.entries(filters).filter(([key]) => key !== name));
        return { relax: [name], would_match: this.#count(buildWhere(others)) };
      })
      .filter((suggestion) => suggestion.would_match > 0)
      .slice(0, 5);
  }
}

function subtotal(lines: ProjectView['lines']): number {
  return lines.reduce((sum, line) => sum + line.quantity * line.unit_price_minor, 0);
}

function toSearchItem(product: Product): SearchItem {
  const { id, name, category, material, maker, period, width_mm, price_minor, currency, stock_state } = product;
  return { id, name, category, material, maker, period, width_mm, price_minor, currency, stock_state };
}

const toSql = (clauses: readonly string[]) => (clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '');

const EXACT_COLUMNS: Record<string, string> = {
  category: 'category',
  material: 'material',
  availability: 'stock_state',
  maker: 'maker',
  period: 'period',
  country: 'country',
  city: 'city',
};
const RANGES: readonly { field: string; column: string; op: string }[] = [
  ...LIMIT_FIELDS,
  { field: 'width_gte_mm', column: 'width_mm', op: '>=' },
  { field: 'price_gte_minor', column: 'price_minor', op: '>=' },
];

/** Column names and operators come from the constants above; every caller value is a bound parameter. */
function buildWhere(filters: Filters): { clauses: string[]; params: SQLInputValue[] } {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  for (const [name, value] of Object.entries(filters)) {
    const exact = EXACT_COLUMNS[name];
    const range = RANGES.find((candidate) => candidate.field === name);
    if (exact) {
      clauses.push(`lower(${exact}) = ?`);
      params.push(String(value).toLowerCase());
    } else if (range) {
      clauses.push(`${range.column} ${range.op} ?`);
      params.push(value);
    } else if (name === 'query') {
      for (const word of String(value).toLowerCase().split(/\s+/)) {
        clauses.push('instr(search_text, ?) > 0');
        params.push(word);
      }
    }
  }
  return { clauses, params };
}

function productNotFound(ids: readonly string[]): DomainError {
  return new DomainError(
    'PRODUCT_NOT_FOUND',
    `Unknown product ID: ${ids.join(', ')}.`,
    'Use IDs returned by search_catalog.',
  );
}

function toBusyError(error: unknown): unknown {
  // Extended result codes keep the primary code in the low byte.
  if (error instanceof Error && 'errcode' in error && (Number(error.errcode) & 0xff) === SQLITE_BUSY) {
    return new DomainError(
      'BACKEND_BUSY',
      'The catalog service is busy and nothing was saved.',
      'Retry shortly. For a save, reuse the same idempotency_key.',
      true,
    );
  }
  return error;
}
