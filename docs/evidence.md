# Evidence

Runs are from 2026-12-30 and, for Milestone B, 2026-12-31 (UTC), on Windows 11 with Docker Desktop (Docker 29.9.3, Compose 5.7.0). Node ran only in containers.

## Status by proof level

| Level                                               | Status                 | Evidence                                     |
| --------------------------------------------------- | ---------------------- | -------------------------------------------- |
| Domain, backend and MCP over real local HTTP        | `PASSED`               | Unit and integration runs below              |
| Controlled JWT, key set and resource metadata tests | `PASSED`               | Security run below; generated keys, no login |
| Docker acceptance                                   | `PASSED`               | `scripts/docker-acceptance.sh`, below        |
| Hosted CI                                           | `PASSED`               | Commits `41b25ef` and `8ed27af`; links below |
| Live OAuth sign-in, token and refresh               | `PASSED`               | Auth0, gateway on loopback; section below    |
| Refresh token rotation                              | `PASSED`               | Second attempt, after a setting was changed  |
| Public HTTPS requests from outside the host         | `BLOCKED_PREREQUISITE` | Nothing is deployed                          |
| Claude acceptance                                   | `NOT_RUN`              | Needs the row above                          |
| ChatGPT reads / writes                              | `NOT_RUN` / `NOT_RUN`  | Same, and depends on the account's plan      |

## Versions

| Component                                                    | Version                           |
| ------------------------------------------------------------ | --------------------------------- |
| Node (official `node:24.24.0-trixie-slim`, pinned by digest) | 24.24.0                           |
| `@modelcontextprotocol/server`, `client`                     | 2.6.0                             |
| `@modelcontextprotocol/node` / `express`                     | 2.1.3 / 2.0.3                     |
| `@modelcontextprotocol/sdk` (legacy client test only)        | 1.32.3                            |
| TypeScript / typescript-eslint / ESLint / Prettier           | 6.0.3 / 8.79.0 / 10.17.0 / 3.10.3 |
| Express / jose / Zod                                         | 5.3.0 / 6.3.1 / 4.6.7             |

`npm audit` reported 0 known vulnerabilities on this date.

## Local checks

Run on 2026-12-31 as separate commands at the same time in the toolbox container, not as one `npm run check`.

| Command                    | Exit | Result                    |
| -------------------------- | ---- | ------------------------- |
| `npm run check:node`       | 0    | v24.24.0 matches the pins |
| `npm run typecheck`        | 0    |                           |
| `npm run lint`             | 0    |                           |
| `npm run format:check`     | 0    |                           |
| `npm run build`            | 0    |                           |
| `npm run test:unit`        | 0    | 29 passed, 0 failed       |
| `npm run test:integration` | 0    | 24 passed, 0 failed       |
| `npm run test:security`    | 0    | 39 passed, 0 failed       |

The counts are those of the Node test runner, which counts a parent test and each of its subtests. Integration and security
tests start the backend and the gateway as separate processes with temporary databases.

## Live sign-in with Auth0

2026-12-31, 03:19 to 03:39 UTC. Issuer `https://dev-623k1iypprrq7lvc.us.auth0.com/`. The gateway ran from `compose.public.yaml` on
loopback, with the public settings and the public resource URL. Two test users signed in by hand in a browser, through
`scripts/oauth-login.ts`. The checks are the phases of `scripts/live-check.ts`, unless noted.

| Check                                                             | Result                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Discovery at startup                                              | Passed                                                                          |
| Authorization code + PKCE S256, `resource`, `state` and `iss`     | Passed, four sign-ins                                                           |
| Access token                                                      | Header type `at+jwt`, the exact audience, valid for one hour                    |
| User 1, both scopes: search, details, comparison, save, same save | Passed; one revision and one audit event                                        |
| User 1, only `catalog:read`                                       | Reads passed; save got 403; the stored project did not change                   |
| User 2 saves to user 1's project                                  | `PROJECT_NOT_FOUND`; a save to the own project passed                           |
| No token, changed token, real ID token                            | 401 each                                                                        |
| User 1's valid token at a gateway with another audience           | 401, logged reason `aud`; a second gateway was started for this                 |
| Refresh                                                           | Passed; the new access token works                                              |
| Refresh token rotation, 03:25 UTC                                 | **Failed:** rotation was off at the issuer, which returned no new refresh token |
| Refresh token rotation, 03:38 UTC, after it was turned on         | Passed; a different refresh token, and the new access token works               |
| Old refresh token used again                                      | Refused with `invalid_grant`; the issuer then refused the newest one as well    |
| Service logs searched for tokens, subjects and notes              | None found                                                                      |

The test application has a rotation overlap of 0 seconds, so the reuse check is strict.

Unknown resources and callback addresses were refused by the issuer, and the sign-in page offered no public sign-up.

The tool checks ran inside the gateway's network, at `127.0.0.1:3000`. The port published on the PC, `127.0.0.1:8933`, was checked
with an anonymous request (401) and a tool listing with a real token (200).

The tenant was in Auth0's automatic trial period. These results do not prove the same behaviour on the Free plan.

## Docker acceptance

`bash scripts/docker-acceptance.sh` finished with exit code 0. On an isolated Compose project it checked:

- both images run the pinned Node as a non-root user; the backend has no host port, and the gateway is bound to 127.0.0.1;
- the gateway image has no catalog fixture, and a foreign Host header gets 403;
- search, details, comparison, save, replay, key conflict, isolation between users and read-only denial;
- after the backend container was recreated: same project revision, one audit event, and the save still replays;
- with the backend stopped: `BACKEND_UNAVAILABLE`;
- no secret, note or user name in the service logs, and a clean gateway stop.

## Hosted CI

[Run 52853859524](https://github.com/cameraphp/remote-mcp-catalog-server/actions/runs/52853859524), first attempt, for commit
`41b25ef584400d75e56fe21260e0c809edbdf084`:

- `checks`: success with Node v24.24.0; 29 unit, 22 integration and 30 security tests passed, 0 failed.
- `docker-acceptance`: success on a GitHub-hosted Linux runner.

[Run 52883657698](https://github.com/cameraphp/remote-mcp-catalog-server/actions/runs/52883657698), 2026-12-30, first attempt, for
commit `8ed27af78fe41819f768ee97c7bff144e8be0e18`: both jobs succeeded, with 29 unit, 22 integration and 39 security tests passed.

This record was added in a later commit. That commit has its own run in the Actions tab.

## Tests written first

What was observed, in order:

1. Domain tests failed because the store and comparison modules did not exist. After the first implementation, 24 of 25
   passed. The remaining failure was a mistake in the test, which expected six matches with the default limit of five.
2. Integration and access tests failed because the services did not exist, then passed (20 and 5).
3. The Milestone A2 tests ran against the A1 gateway. Configuration and OAuth tests failed. Of the 16 HTTP tests, 9 failed and
   7 already passed through the SDK or earlier work. All passed after the A2 implementation.
4. For the sign-in scopes in the 401, the two changed tests failed first (one access, one OAuth). The test sign-in client's eight
   tests failed before the script existed. All passed afterwards.

The four tests in `scripts.test.ts`, the token type test and the "piece was sold" replay test were added after the code they
cover, so they are not test-first.

## Not covered

- The remote smoke script has run only against loopback, and labels that output as not remote.
- Key rotation at the issuer was not exercised.
- MCP Inspector was not used.
- No load, latency or coverage was measured.
- The systemd units and the nginx site have not run on the real host. The nginx template passed `nginx -t` and request checks in a
  container, with server-wide settings like those of the host.
