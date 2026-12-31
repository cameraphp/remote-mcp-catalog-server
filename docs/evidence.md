# Evidence

Runs are from 2026-12-30 and, for Milestones B and C, 2026-12-31 (UTC), on Windows 11 with Docker Desktop (Docker 29.9.3, Compose 5.7.0). Node ran only in containers.

## Status by proof level

| Level                                               | Status                | Evidence                                     |
| --------------------------------------------------- | --------------------- | -------------------------------------------- |
| Domain, backend and MCP over real local HTTP        | `PASSED`              | Unit and integration runs below              |
| Controlled JWT, key set and resource metadata tests | `PASSED`              | Security run below; generated keys, no login |
| Docker acceptance                                   | `PASSED`              | `scripts/docker-acceptance.sh`, below        |
| Hosted CI                                           | `PASSED`              | Commits listed below                         |
| Live OAuth sign-in, token and refresh               | `PASSED`              | Auth0, gateway on loopback; section below    |
| Refresh token rotation                              | `PASSED`              | Second attempt, after a setting was changed  |
| Public HTTPS requests from outside the host         | `PASSED`              | Deployed release `d9156a7`; section below    |
| Claude acceptance                                   | `PASSED`              | Custom connector, two chats; section below   |
| ChatGPT reads / writes                              | `NOT_RUN` / `NOT_RUN` | Optional; depends on the account's plan      |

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

## Public server

2026-12-31, 03:51 to 04:55 UTC, release `d9156a720fd918662cdf3e1d7a644bcc80114877` (archive SHA-256
`d1ec720a4fb79b22b48f6564516a0c2c58b0a54db0d6b44c82aa8e42bd7e61fa`, the same on both sides of the transfer). All checks ran from the
owner's PC over the internet unless noted.

| Check                                                                  | Result                                                                               |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Certificate                                                            | Valid chain for the host name, TLS 1.3, expires 2027-03-31; a renewal dry run passed |
| `POST /mcp` without a token                                            | 401 with both scopes and the metadata URL, no redirect                               |
| Resource metadata                                                      | Exact resource and issuer                                                            |
| Ports of the gateway and the backend                                   | Not reachable from the internet                                                      |
| Foreign `Host`                                                         | Not served by this site; the gateway itself answered 403 on loopback                 |
| Foreign `Origin` / 70 kB body                                          | 403 / 413                                                                            |
| `npm run smoke:remote` with a real token                               | Passed; four tools                                                                   |
| `live-check`: `writer`, `reader`, `other-user`, `rejected`             | Passed, with the same results as on loopback                                         |
| Backend service restarted after a save                                 | Same revision and audit count; the save still replays                                |
| MCP Inspector 2.21.0, command line, in a throwaway container           | Lists the four tools                                                                 |
| Service and site logs searched for tokens, secrets, subjects and notes | None found; the site's error log holds client addresses                              |

The first renewal dry run ended with a broken pipe because the SSH session closed during certbot's random wait. It passed when repeated
without that wait. The other sites on the host answered the same before and after each change.

Before the deployment, the installation, project seeding, restart and removal were rehearsed in a local Ubuntu 24.04 container with
systemd. The removal has not been run on the host.

## Claude

2026-12-31. The server works with Claude as a custom connector. The owner added it with an own OAuth client and signed in with
the first test user. "Reported" is what the owner saw in Claude; "server" is what the logs and the stored project show.

| Step                                                 | Reported                                                   | Server                                                                                              |
| ---------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Sign-in and tools                                    | Connected, four tools listed                               | Authenticated requests from user 1 from 04:31 UTC                                                   |
| Search: walnut sideboard, under 180 cm, under $4,000 | Width under 1800 mm and price under 400000 cents           | `search_catalog` ok, 04:34:14                                                                       |
| Details                                              | Arven Low Sideboard, $2,890.00, 165 x 45 x 78 cm, in stock | `get_product` ok, 04:34:55                                                                          |
| Comparison                                           | Arven $2,890.00 / 165 cm, Marlo $3,999.99 / 179.9 cm       | `compare_items` ok, 04:35:59                                                                        |
| Save                                                 | Arven saved; 2 products, subtotal $6,889.99                | `save_to_project` ok, 04:36:28; revision 2 to 3, one new audit event, same subtotal                 |
| The same save in a new chat                          | "Saved" one Arven; 2 products, subtotal still $6,889.99    | `search_catalog` ok, 04:50:45; `save_to_project` ok, 04:53:19; revision 3 to 4, one new audit event |
| Errors                                               | None                                                       | None                                                                                                |

**Approvals, as reported by the owner:** Claude asked before every tool call in both chats, including both saves, and the owner chose
"allow once" each time. The second save prompt showed the product, the quantity and the idempotency key. That key is the one stored on
the server. The server cannot see approvals. In the second chat it received only a search and a save, no details or comparison.

**Why the second save added nothing:** Claude sent a different idempotency key in the new chat, so the server treated it as a new save
and not as a retry. `quantity` is the amount the project should end up with, so writing 1 over 1 left one piece and the same subtotal.
Only the revision and the audit count grew. A retry with the same key was therefore not tested from Claude; `live-check` covers it.

**Limitation found:** tool results are not logged, but the stored receipt and the code show what the second save returned:
`Saved: 1 x Arven Low Sideboard`, with `replayed: false`. Nothing in that result says that the piece was already there, so Claude's
answer that it saved one follows the tool's own wording. The code was not changed.

The Marlo piece was already in the project from the checks above.

Not tested: a token refresh by Claude, a read-only connection from Claude, ChatGPT.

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

[Run 52895417545](https://github.com/cameraphp/remote-mcp-catalog-server/actions/runs/52895417545), 2026-12-31, first attempt, for
commit `d9156a720fd918662cdf3e1d7a644bcc80114877`, the deployed release: both jobs succeeded, with 29 unit, 24 integration and 39
security tests passed.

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

- Key rotation at the issuer was not exercised.
- Backup, restore and rollback to an earlier release were not exercised on the host.
- Latency and coverage were not measured. A 20-second local load run was used only to size the memory limits.
- No tool lets the assistant view or remove the pieces in a project, so that was not tested.
