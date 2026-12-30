import { createHash, timingSafeEqual } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import * as z from 'zod/v4';
import { DomainError, toErrorBody, type ErrorCode } from '../../packages/contracts/errors.ts';
import {
  decodePrincipal,
  lookupInputSchema,
  PRINCIPAL_HEADER,
  REQUEST_ID_HEADER,
  SCOPES,
  type Principal,
} from '../../packages/contracts/internal.ts';
import { projectIdSchema, saveInputSchema, searchInputSchema } from '../../packages/contracts/tools.ts';
import { describeError, type Logger } from '../../packages/runtime/log.ts';
import type { CatalogStore } from './database.ts';

const HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  INVALID_CURSOR: 400,
  PRODUCT_NOT_FOUND: 404,
  PROJECT_NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409,
  PRODUCT_NOT_SAVEABLE: 422,
  BACKEND_BUSY: 503,
  BACKEND_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

const digest = (value: string) => createHash('sha256').update(value).digest();

export function createBackendApp(options: { store: CatalogStore; serviceCredential: string; log: Logger }): Express {
  const { store, log } = options;
  const expected = digest(options.serviceCredential);
  const app = express();
  app.disable('x-powered-by');

  app.get('/healthz', (_req, res) => void res.json({ status: 'ok' }));
  app.get('/readyz', (_req, res) => {
    store.ping();
    res.json({ status: 'ready' });
  });

  app.use((req, res, next) => {
    const started = performance.now();
    res.on('finish', () =>
      log('request', {
        request_id: safeRequestId(req.get(REQUEST_ID_HEADER)),
        method: req.method,
        route: typeof res.locals.route === 'string' ? res.locals.route : 'unmatched',
        status: res.statusCode,
        duration_ms: Math.round(performance.now() - started),
      }),
    );
    next();
  });

  // Only the gateway holds the service credential, so only the gateway can assert a principal.
  app.use((req, res, next) => {
    const [scheme, credential] = (req.get('authorization') ?? '').split(' ');
    const principal = decodePrincipal(req.get(PRINCIPAL_HEADER));
    if (scheme !== 'Bearer' || !credential || !timingSafeEqual(digest(credential), expected) || !principal) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    res.locals.principal = principal;
    next();
  });
  app.use(express.json({ limit: '16kb' }));

  const route = (
    name: string,
    scope: string,
    work: (req: Request, principal: Principal) => unknown,
  ): RequestHandler => {
    return (req, res) => {
      res.locals.route = name;
      const principal = res.locals.principal as Principal;
      if (!principal.scopes.includes(scope)) {
        res.status(403).json({ error: 'forbidden' });
        return;
      }
      res.json(work(req, principal));
    };
  };

  app.post(
    '/internal/catalog/search',
    route('search', SCOPES.catalogRead, (req) => store.search(parse(searchInputSchema, req.body))),
  );
  app.post(
    '/internal/catalog/lookup',
    route('lookup', SCOPES.catalogRead, (req) => store.lookup(parse(lookupInputSchema, req.body).product_ids)),
  );
  app.post(
    '/internal/projects/save',
    route('save', SCOPES.projectsWrite, (req, principal) => store.save(principal, parse(saveInputSchema, req.body))),
  );
  // Verification endpoint for tests and operators; deliberately not an MCP tool.
  app.get(
    '/internal/projects/:id',
    route('read_project', SCOPES.projectsRead, (req, principal) =>
      store.readProject(principal, req.params.id === 'default' ? undefined : parse(projectIdSchema, req.params.id)),
    ),
  );

  app.use((_req, res) => void res.status(404).json({ error: 'not_found' }));
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error instanceof DomainError) {
      res.status(HTTP_STATUS[error.code]).json(toErrorBody(error));
      return;
    }
    const status = bodyParserStatus(error);
    if (status !== undefined) {
      res.status(status).json(toErrorBody(invalidRequest()));
      return;
    }
    log('unexpected_error', { error: describeError(error) });
    res
      .status(500)
      .json(toErrorBody(new DomainError('INTERNAL_ERROR', 'Unexpected catalog service error.', 'Try again later.')));
  });
  return app;
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidRequest();
  return result.data;
}

const invalidRequest = () =>
  new DomainError('VALIDATION_ERROR', 'The catalog service rejected the request.', 'Check the tool arguments.');

function bodyParserStatus(error: unknown): number | undefined {
  const status = error instanceof Error && 'status' in error ? Number(error.status) : NaN;
  return status >= 400 && status < 500 ? status : undefined;
}

const safeRequestId = (value: string | undefined) => (value && /^[A-Za-z0-9-]{1,64}$/.test(value) ? value : undefined);
