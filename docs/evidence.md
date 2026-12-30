# Evidence

All runs are from 2026-12-30, on Windows 11 with Docker Desktop (Docker 29.9.3, Compose 5.7.0). Node ran only in containers.

## Status by proof level

| Level                                               | Status                 | Evidence                                     |
| --------------------------------------------------- | ---------------------- | -------------------------------------------- |
| Domain, backend and MCP over real local HTTP        | `PASSED`               | Unit and integration runs below              |
| Controlled JWT, key set and resource metadata tests | `PASSED`               | Security run below; generated keys, no login |
| Docker acceptance                                   | `PASSED`               | `scripts/docker-acceptance.sh`, below        |
| Hosted CI                                           | `PASSED`               | Commit `41b25ef`; run linked below           |
| Live OAuth sign-in, token and refresh               | `BLOCKED_PREREQUISITE` | No authorization server has been provided    |
| Public HTTPS requests from outside the host         | `BLOCKED_PREREQUISITE` | No hosting target has been approved          |
| Claude acceptance                                   | `NOT_RUN`              | Needs the two rows above                     |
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

Run as separate commands at the same time in the toolbox container, not as one `npm run check`.

| Command                    | Exit | Result                    |
| -------------------------- | ---- | ------------------------- |
| `npm run check:node`       | 0    | v24.24.0 matches the pins |
| `npm run typecheck`        | 0    |                           |
| `npm run lint`             | 0    |                           |
| `npm run format:check`     | 0    |                           |
| `npm run build`            | 0    |                           |
| `npm run test:unit`        | 0    | 29 passed, 0 failed       |
| `npm run test:integration` | 0    | 22 passed, 0 failed       |
| `npm run test:security`    | 0    | 30 passed, 0 failed       |

The counts are those of the Node test runner, which counts a parent test and each of its subtests. Integration and security
tests start the backend and the gateway as separate processes with temporary databases.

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

This record was added in a later commit that changes documentation only. That commit has its own run in the Actions tab.

## Tests written first

What was observed, in order:

1. Domain tests failed because the store and comparison modules did not exist. After the first implementation, 24 of 25
   passed. The remaining failure was a mistake in the test, which expected six matches with the default limit of five.
2. Integration and access tests failed because the services did not exist, then passed (20 and 5).
3. The Milestone A2 tests ran against the A1 gateway. Configuration and OAuth tests failed. Of the 16 HTTP tests, 9 failed and
   7 already passed through the SDK or earlier work. All passed after the A2 implementation.

The two tests in `scripts.test.ts`, the token type test and the "piece was sold" replay test were added after the code they
cover, so they are not test-first.

## Not covered

- The remote smoke script has run only against loopback, and labels that output as not remote.
- Key rotation at the issuer was not exercised.
- MCP Inspector was not used.
- No load, latency or coverage was measured.
