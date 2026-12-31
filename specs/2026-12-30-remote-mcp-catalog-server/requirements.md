# Requirements: Remote MCP Catalog Server

Written 2026-12-30, before implementation. IDs are stable; tests and evidence refer to them.

## Scope

- **Milestone A:** a local, tested MCP gateway in front of a separate mock backend, with synthetic furniture data.
- **Milestone B** (added 2026-12-30): a person signs in through a real authorization server and the gateway accepts the token.
- **Milestone C** (added 2026-12-30): the same gateway runs at `https://mcp-catalog.solidscripts.io/mcp` and Claude uses it as
  a custom connector.

`validation.md` has the state of each one.

## Defaults

| Setting               | Default                                                                 |
| --------------------- | ----------------------------------------------------------------------- |
| Currency              | USD only, integer minor units; tax, shipping and installation excluded  |
| Dimensions            | integer millimetres                                                     |
| Search limit          | 5, maximum 20                                                           |
| Sort                  | `price_asc`, ties broken by product ID                                  |
| Saveable stock states | `in_stock`, `made_to_order`                                             |
| Deployment profile    | `public` (strict); `local` must be chosen explicitly                    |
| Transport             | Streamable HTTP at `/mcp`, stateless, JSON responses for modern clients |

## Tools and domain

- **R-TOOL-1** Exactly four tools: `search_catalog`, `get_product`, `save_to_project`, `compare_items`, each with strict
  input and output schemas and correct annotations (`openWorldHint: false`; only save is a write).
- **R-TOOL-2** Results carry `structuredContent` plus a short text rendering. Serialized budgets: 12 KiB for search, save
  and compare; 20 KiB for detail.
- **R-TOOL-3** Domain failures are tool results with `isError: true`, a stable code, a retryable flag and guidance.
- **R-SRCH-1** `width_lt_mm: 1800` excludes 1800 mm and `price_lt_minor: 400000` excludes 400000. Inclusive limits have
  distinct names (`*_lte_*`); conflicting forms are rejected.
- **R-SRCH-2** Material means the primary material. A walnut-coloured finish does not match `material: "walnut"`.
- **R-SRCH-3** No match is a successful empty result that names filters worth relaxing. Filters are never relaxed silently.
- **R-SRCH-4** Unknown fields, invalid ranges, oversized input and unsupported currencies are rejected.
- **R-PAGE-1** Opaque, integrity-protected cursors bound to filters, sort and catalog revision. Reuse with other filters
  or a tampered cursor returns `INVALID_CURSOR` and says how to restart.
- **R-PAGE-2** Traversal of a fixed revision has no gaps or duplicates.
- **R-PROD-1** Detail for any known product, including sold ones, without implying it can be bought. Unknown ID returns
  `PRODUCT_NOT_FOUND`.
- **R-PROD-2** Descriptions are untrusted data: length-limited, serialized safely, never interpreted.
- **R-CMP-1** Compare 2–4 distinct IDs in requested order with deterministic fit flags. No "best" product, no hidden
  failed constraint, no currency conversion.

## Saving

- **R-SAVE-1** Sets (does not increment) the quantity of one product in a project owned by the caller. It is a wishlist
  write, not a purchase or a reservation. Sold or reserved pieces are rejected.
- **R-SAVE-2** `project_id` is optional. When omitted, the caller's seeded default project is used. The project ID used is
  always returned.
- **R-SAVE-3** An explicit ID that is missing or belongs to someone else returns the same `PROJECT_NOT_FOUND`.
- **R-SAVE-4** `idempotency_key` is required. Same principal, project, key and payload returns the stored receipt without a
  second mutation; a changed payload returns `IDEMPOTENCY_CONFLICT`. The request hash is computed after the default
  project is resolved.
- **R-SAVE-5** Ownership, product check, receipt, line update and audit event happen in one transaction, acknowledged only
  after commit.
- **R-SAVE-6** Saved state survives a backend restart; a lost acknowledgement can be retried safely with the same key.

## Architecture and trust

- **R-ARCH-1** Gateway and backend are separate processes that talk over HTTP. With the backend stopped, tools fail with
  `BACKEND_UNAVAILABLE`.
- **R-ARCH-2** The backend requires a service credential and a principal assertion made by the gateway. Caller-supplied
  identity headers or arguments are ignored or rejected.
- **R-ARCH-3** The incoming MCP bearer token is never forwarded to the backend.
- **R-ARCH-4** All SQLite access lives in one module built on `node:sqlite`.

## Authentication

- **R-AUTH-1** `AUTH_MODE=local_bearer`: generated, uncommitted tokens for synthetic principals. Local profile only.
- **R-AUTH-2** `AUTH_MODE=oauth`: resource server only. Verifies issuer, signature, algorithm, audience, expiry, not-before
  and scopes with an established library; rejects ID tokens. Identity is `iss` + `sub`, never `client_id`.
- **R-AUTH-3** Every tool requires `catalog:read`; save also requires `projects:write`. 401 for missing or invalid tokens,
  403 `insufficient_scope` otherwise, before any mutation. A 401 names `catalog:read projects:write`, because clients request
  exactly the scopes in that challenge; a 403 names only the scopes of the refused operation.
- **R-AUTH-4** RFC 9728 metadata at the path-specific well-known URL with a root fallback; `resource` is the configured
  canonical `/mcp` URL and never derived from request headers.
- **R-AUTH-5** `projects:read` protects only the private backend verification endpoint. Neither it nor `offline_access`
  appears in `scopes_supported` or in challenges.

## Test sign-in client

- **R-LOGIN-1** `scripts/oauth-login.ts` uses authorization code + PKCE S256, a random state, a one-shot loopback callback and
  the exact `resource` in authorization, token and refresh requests. Tokens are stored in `.secrets/` and never printed.
- **R-LOGIN-2** A wrong or missing state, a wrong issuer, or a missing issuer that the server advertises stops the sign-in
  before the code is used.
- **R-LOGIN-3** The token is checked with the gateway's own rules. A token it would refuse is reported as a failure.

## Transport and operations

- **R-MCP-1** Works with a v2 client and with a pinned 2025-era v1 client through the SDK's stateless compatibility.
- **R-MCP-2** GET, DELETE, unknown methods and header/body mismatch behave as the selected SDK defines.
- **R-SEC-1** Host allowlist and exact Origin allowlist; a present, unlisted Origin gets 403. A missing Origin is allowed.
- **R-SEC-2** Body limits, per-IP and per-principal rate limits, bounded upstream timeouts, no automatic retries.
- **R-SEC-3** Structured logs without tokens, Authorization headers, notes, raw principals or request bodies.
- **R-SEC-4** Incomplete or unsafe public configuration prevents startup.
- **R-OPS-1** Liveness and readiness expose only minimal status; shutdown closes HTTP, SDK and database resources.
- **R-OPS-2** Non-root images, private backend network, loopback-only host ports, persistent volume.

## Failure behaviour

| Code                   | Meaning                                         | Retry                                      |
| ---------------------- | ----------------------------------------------- | ------------------------------------------ |
| `VALIDATION_ERROR`     | Backend rejected the request shape              | No, fix the input                          |
| `PRODUCT_NOT_FOUND`    | Unknown product ID                              | No                                         |
| `PRODUCT_NOT_SAVEABLE` | Sold or reserved                                | No                                         |
| `PROJECT_NOT_FOUND`    | Missing project, or not the caller's            | No                                         |
| `INVALID_CURSOR`       | Tampered, stale or mismatched cursor            | Restart without a cursor                   |
| `IDEMPOTENCY_CONFLICT` | Key already used for a different save           | Only with a new key                        |
| `BACKEND_BUSY`         | Database lock not obtained in time              | Yes; for a save, with the same key         |
| `BACKEND_UNAVAILABLE`  | Backend unreachable, timed out or replied badly | Yes; for a save, with the same key         |
| `INTERNAL_ERROR`       | Unexpected gateway failure                      | A save's outcome is unknown; same key only |
