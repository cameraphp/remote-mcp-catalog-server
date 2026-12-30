import type * as z from 'zod/v4';
import { DomainError, errorBodySchema } from '../../packages/contracts/errors.ts';
import {
  encodePrincipal,
  lookupOutputSchema,
  PRINCIPAL_HEADER,
  REQUEST_ID_HEADER,
  saveResponseSchema,
  type LookupOutput,
  type Principal,
  type SaveResponse,
} from '../../packages/contracts/internal.ts';
import {
  searchOutputSchema,
  type SaveInput,
  type SearchInput,
  type SearchOutput,
} from '../../packages/contracts/tools.ts';
import { describeError, type Logger } from '../../packages/runtime/log.ts';

export interface Caller {
  principal: Principal;
  requestId: string;
}

export interface BackendClientOptions {
  baseUrl: URL;
  serviceCredential: string;
  timeoutMs: number;
  log: Logger;
}

const MAX_RESPONSE_BYTES = 256 * 1024;

/**
 * HTTP client for the private catalog service. It authenticates with its own service credential and asserts the verified
 * principal; the caller's MCP token never reaches this class. Requests are never retried automatically.
 */
export class BackendClient {
  readonly #options: BackendClientOptions;

  constructor(options: BackendClientOptions) {
    this.#options = options;
  }

  search(caller: Caller, input: SearchInput): Promise<SearchOutput> {
    return this.#post(caller, '/internal/catalog/search', input, searchOutputSchema);
  }

  lookup(caller: Caller, productIds: readonly string[]): Promise<LookupOutput> {
    return this.#post(caller, '/internal/catalog/lookup', { product_ids: productIds }, lookupOutputSchema);
  }

  save(caller: Caller, input: SaveInput): Promise<SaveResponse> {
    return this.#post(caller, '/internal/projects/save', input, saveResponseSchema, true);
  }

  async isReady(): Promise<boolean> {
    try {
      const response = await fetch(new URL('/readyz', this.#options.baseUrl), {
        signal: AbortSignal.timeout(this.#options.timeoutMs),
        redirect: 'error',
      });
      await response.body?.cancel();
      return response.ok;
    } catch {
      return false;
    }
  }

  async #post<T extends z.ZodType>(
    caller: Caller,
    path: string,
    body: unknown,
    schema: T,
    isWrite = false,
  ): Promise<z.output<T>> {
    const { baseUrl, serviceCredential, timeoutMs, log } = this.#options;
    let status: number;
    let payload: unknown;
    try {
      const response = await fetch(new URL(path, baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${serviceCredential}`,
          [PRINCIPAL_HEADER]: encodePrincipal(caller.principal),
          [REQUEST_ID_HEADER]: caller.requestId,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
      status = response.status;
      payload = JSON.parse(await readBounded(response));
    } catch (error) {
      log('backend_call_failed', { request_id: caller.requestId, path, error: describeError(error) });
      throw unavailable(isWrite);
    }

    if (status === 200) {
      const result = schema.safeParse(payload);
      if (result.success) return result.data;
    } else {
      const failure = errorBodySchema.safeParse(payload);
      if (failure.success) {
        const { code, message, guidance, retryable } = failure.data;
        throw new DomainError(code, message, guidance, retryable);
      }
    }
    log('backend_bad_response', { request_id: caller.requestId, path, status });
    throw unavailable(isWrite);
  }
}

async function readBounded(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new Error('response too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function unavailable(isWrite: boolean): DomainError {
  return isWrite
    ? new DomainError(
        'BACKEND_UNAVAILABLE',
        'The catalog service did not confirm the save. It may or may not have been stored.',
        'Retry the identical save with the same idempotency_key; it cannot be applied twice.',
        true,
      )
    : new DomainError(
        'BACKEND_UNAVAILABLE',
        'The catalog service is not available.',
        'Nothing was changed. Retry shortly.',
        true,
      );
}
