# Build report

Resumable checkpoint, 2026-12-30.

**Milestone A is complete.** B (live OAuth) and C (public hosting and a real assistant client) have not started.

## Slices

| Slice | Content                                                                     | State                          |
| ----- | --------------------------------------------------------------------------- | ------------------------------ |
| A1    | Specs, contracts, fixtures, backend, gateway with local tokens, four tools  | Done; tests passed             |
| A2    | Token verification, metadata, challenges, Host/Origin, limits, safe startup | Done; tests passed             |
| A3    | Runtime images, Docker acceptance, CI workflow, documentation               | Done; Docker acceptance passed |

Each slice was checked before the next one started. This report was a stub until A3 and was then written for all three.

## Inventory

- `apps/mcp`: gateway. `apps/mock-backend`: catalog and projects service. `packages`: shared contracts and runtime helpers.
- `fixtures`: 30 fictional pieces and three projects for two synthetic users.
- `scripts`: local secrets, demo client, owner seeding, project check, Node pin check, remote smoke client, Docker acceptance.
- `tests`: unit, integration and security suites. `specs` and `docs`: requirements, design, runbooks and evidence.

Versions, commands, exit codes and test counts: [docs/evidence.md](docs/evidence.md).

## Decisions worth knowing

- Node runs only in containers, pinned to 24.24.0 in the Dockerfile and in CI.
- An idempotency key is scoped to one user and one project.
- `projects:read` and `offline_access` are never advertised.
- The configuration defaults to the strict public profile. Local tokens need `DEPLOYMENT=local`.

## Open problems

None known for Milestone A. Limits are listed in the README and in `docs/security.md`.

## Next step

Provide an authorization server for Milestone B: its issuer URL, an API or audience equal to the final `/mcp` URL, the scopes
`catalog:read` and `projects:write`, a registered client, and two test users. Then set `AUTH_MODE=oauth` as described in
[docs/deployment.md](docs/deployment.md) and test a real sign-in.
