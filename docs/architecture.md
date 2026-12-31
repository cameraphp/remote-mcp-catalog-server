# Architecture

## Services

| Part                 | Owns                                                                               | Never does                             |
| -------------------- | ---------------------------------------------------------------------------------- | -------------------------------------- |
| `apps/mcp`           | MCP protocol, token checks, scopes, Host/Origin, limits, output budgets, comparing | Read the database or hold catalog data |
| `apps/mock-backend`  | Search, cursors, project ownership, transactions, receipts, audit events           | Speak MCP or see an MCP access token   |
| `packages/contracts` | Zod schemas for tools and the private API, error codes                             | Hold behaviour beyond validation       |
| `packages/runtime`   | Environment parsing, logging, HTTP start and shutdown                              | Know about MCP or the catalog          |

They are separate processes and, with Docker, separate images. The gateway image does not contain the catalog fixture, and the Docker
acceptance run checks that.

## Request path

1. Request log and request ID, Host allowlist, per-address limit.
2. On `/mcp`: Origin allowlist, bearer verification with `catalog:read`, per-user limit, 64 KB body limit.
3. The SDK handler (`createMcpHandler`) validates the protocol, checks that headers match the body, applies the tool's scope
   requirement and validates arguments. It builds a fresh server object for each request; the backend client is shared.
4. The tool calls the backend over HTTP with a timeout. There are no automatic retries.
5. The SDK validates the structured output. The gateway enforces the byte budget.

Modern clients (protocol 2026-07-28) get one JSON response. Clients from 2025 are served by the SDK's stateless
compatibility on the same endpoint. There are no sessions, and GET and DELETE answer 405. The old `/sse` transport is not
implemented.

## Who the user is

The gateway verifies the token and derives the user from issuer + subject (`iss` + `sub`), or from the synthetic identity of
a local token. It sends that identity to the backend in a private header, together with the service credential. The backend
accepts the header only with the credential.

This is a trusted-gateway model. The backend believes the gateway, so whoever holds the service credential can act as any
user. It is not end-to-end delegated OAuth.

## Saving

One `BEGIN IMMEDIATE` transaction does all of this:

1. Resolve the project. An omitted ID means the caller's default project.
2. Look for a receipt with the same user, project and key. The same request hash returns the stored receipt; a different hash
   is `IDEMPOTENCY_CONFLICT`.
3. Check that the product exists and is `in_stock` or `made_to_order`.
4. Set the line, increase the project revision, store the receipt and add an audit event.

The answer is sent after commit. If it is lost, the gateway says that the outcome is unknown and asks for the same key again.
The receipt is checked before the product, so a retry still works if the piece was sold in between.

The key is scoped to a user and a project. The same key in two projects means two saves. Omitting the note keeps the current
one; an empty note clears it. Receipts are kept forever in this lab.

## Pagination

A cursor holds the last sort value and product ID, the catalog revision and a hash of the filters and sort, signed with HMAC.
It is not a session and grants no access. The revision is a hash of the catalog fixture, so any catalog change ends old
cursors with a clear message.

## Storage

`node:sqlite` is used only in `apps/mock-backend/database.ts`, and a lint rule enforces that. Node has labelled the module a
release candidate since 24.15.0, so its API could still change; replacing it would touch one file. The database uses WAL
mode, full synchronous writes, foreign keys, strict tables and a 2-second lock timeout that surfaces as `BACKEND_BUSY`.

`node:sqlite` calls are synchronous, so saves run one at a time in the single backend process. That is a deliberate limit of
this lab.
