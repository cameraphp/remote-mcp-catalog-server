# Plan

## Environment

All Node work runs in the pinned container defined by `Dockerfile` (stage `dev`) and `compose.dev.yaml`. `git` and `gh`
run on the host.

## Shape

- `packages/contracts`: Zod schemas shared by both services (tool I/O, internal API, error codes).
- `apps/mock-backend`: HTTP service that owns SQLite. `database.ts` is the only module importing `node:sqlite`.
- `apps/mcp`: gateway. Express for HTTP, the MCP SDK v2 for the protocol, `jose` for JWT verification.
- One npm package with relative imports. Node 24 runs the TypeScript sources directly in development; `tsc` emits plain
  JavaScript for the runtime images.

## Slices

1. **A1** contracts, fixtures, backend, gateway with `local_bearer`, four tools and their tests.
2. **A2** OAuth resource-server verification with controlled keys, metadata, challenges, Host/Origin, limits.
3. **A3** Docker acceptance, CI workflow, remaining documentation.

Behaviour tests are written and run before the code of each slice. `validation.md` records the red and green runs that were
actually observed.

4. **B** sign-in scopes in the 401, a test sign-in client, a public profile, then a real sign-in checked locally.
5. **C** a release archive, two systemd services and one nginx site on an existing host, then checks from outside and in Claude.

## Decisions

- **No Docker on the public host.** The release archive runs with the official Node binary of the pinned version. Compose covers
  the demo and the local rehearsal of the public profile.

- **Cursors** are HMAC-signed keyset positions. They hold no user data and no server state.
- **Idempotency scope** is principal + project + key. The hash covers the resolved project, product, quantity and note.
- **Notes**: an omitted note keeps the existing one; an empty string clears it. A retry of a save must repeat the same form.
- **Receipts** are returned as stored, even if the price or stock changed afterwards, because the save already happened.
- **Timeouts on save** report an unknown outcome and point to a retry with the same key.
