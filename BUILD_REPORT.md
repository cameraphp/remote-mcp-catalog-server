# Build report

Resumable checkpoint, 2026-12-30.

**Milestone A is complete.** The code for B (live OAuth) and the templates for C (public hosting) are prepared. No real sign-in,
deployment or assistant connection has happened yet.

## Slices

| Slice | Content                                                                     | State                          |
| ----- | --------------------------------------------------------------------------- | ------------------------------ |
| A1    | Specs, contracts, fixtures, backend, gateway with local tokens, four tools  | Done; tests passed             |
| A2    | Token verification, metadata, challenges, Host/Origin, limits, safe startup | Done; tests passed             |
| A3    | Runtime images, Docker acceptance, CI workflow, documentation               | Done; Docker acceptance passed |
| B1    | Sign-in scopes in the 401, test sign-in client, public profile, release     | Done; tests passed             |

The table lists finished slices only. Each slice was checked before the next one started. This report was a stub until A3 and was
then written for all three A slices.

## Inventory

- `apps/mcp`: gateway. `apps/mock-backend`: catalog and projects service. `packages`: shared contracts and runtime helpers.
- `fixtures`: 30 fictional pieces and three projects for two synthetic users.
- `scripts`: local secrets, demo client, owner seeding, project check, Node pin check, remote smoke client, test sign-in client,
  Docker acceptance.
- `compose.public.yaml` and `deploy`: public profile for a local rehearsal, release build, systemd and nginx templates.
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

Milestone B needs an authorization server whose API identifier is `https://mcp-catalog.solidscripts.io/mcp`, a registered test
client and two test users. Then run `compose.public.yaml` with its issuer and sign in with `scripts/oauth-login.ts`.
