# Build report

Resumable checkpoint, 2026-12-31.

**Milestones A, B and C are complete.** Release `d9156a7` runs at `https://mcp-catalog.solidscripts.io/mcp`. The checks from outside
passed, and the server works with Claude as a custom connector (2026-12-31).

## Slices

| Slice     | Content                                                                     | State                          |
| --------- | --------------------------------------------------------------------------- | ------------------------------ |
| A1        | Specs, contracts, fixtures, backend, gateway with local tokens, four tools  | Done; tests passed             |
| A2        | Token verification, metadata, challenges, Host/Origin, limits, safe startup | Done; tests passed             |
| A3        | Runtime images, Docker acceptance, CI workflow, documentation               | Done; Docker acceptance passed |
| B1        | Sign-in scopes in the 401, test sign-in client, public profile, release     | Done; tests passed             |
| B2        | Real sign-ins with two users, checked against the local public profile      | Done; all checks passed        |
| C1–C3     | Read-only inspection, deployment on an existing host, checks from outside   | Done; all checks passed        |
| C, Claude | Custom connector used by the owner: reads and two saves in two chats        | Done; see the evidence         |

The table lists finished slices only. Each slice was checked before the next one started. This report was a stub until A3 and was
then written for all three A slices.

## Inventory

- `apps/mcp`: gateway. `apps/mock-backend`: catalog and projects service. `packages`: shared contracts and runtime helpers.
- `fixtures`: 30 fictional pieces and three projects for two synthetic users.
- `scripts`: local secrets, demo client, owner seeding, project check, Node pin check, remote smoke client, test sign-in client,
  live check with real tokens, Docker acceptance.
- `compose.public.yaml` and `deploy`: public profile for a local rehearsal, release build, systemd and nginx templates.
- `tests`: unit, integration and security suites. `specs` and `docs`: requirements, design, runbooks and evidence.

Versions, commands, exit codes and test counts: [docs/evidence.md](docs/evidence.md).

## Decisions worth knowing

- Node runs only in containers, pinned to 24.24.0 in the Dockerfile and in CI.
- An idempotency key is scoped to one user and one project.
- `projects:read` and `offline_access` are never advertised.
- The configuration defaults to the strict public profile. Local tokens need `DEPLOYMENT=local`.

## Open problems

- The Auth0 tenant was in its automatic trial period during the checks. They must be repeated on the Free plan when it ends.

- A save result does not say whether the piece was already in the project, so an assistant can describe a repeated save as a new one.
- No tool lets the assistant view or remove the pieces in a project.
- A token refresh by Claude has not been observed. Access tokens last one hour.

Other limits are listed in the README and in `docs/security.md`.

## Next step

Repeat the sign-in when the Auth0 trial ends. Nothing else is planned.
