# Validation

Test names start with the requirement ID they cover. Results and dates are in [docs/evidence.md](../../docs/evidence.md).

| Requirement    | Checked by                                                                            |
| -------------- | ------------------------------------------------------------------------------------- |
| R-TOOL-1, 2, 3 | `tests/integration/tools.test.ts`; error bodies in every integration suite            |
| R-SRCH-1 to 4  | `tests/unit/search.test.ts`, `tests/integration/tools.test.ts`                        |
| R-PAGE-1, 2    | `tests/unit/search.test.ts`, `tests/integration/tools.test.ts`                        |
| R-PROD-1, 2    | `tests/integration/tools.test.ts`                                                     |
| R-CMP-1        | `tests/unit/compare.test.ts`, `tests/integration/tools.test.ts`                       |
| R-SAVE-1 to 5  | `tests/unit/save.test.ts`, `tests/integration/save.test.ts`                           |
| R-SAVE-6       | `tests/integration/save.test.ts` (restart, lost acknowledgement), Docker run          |
| R-ARCH-1       | `tests/integration/tools.test.ts` (backend stopped), Docker run                       |
| R-ARCH-2       | `tests/security/access.test.ts`, `tests/integration/save.test.ts`                     |
| R-ARCH-3       | `tests/security/http.test.ts` (headers recorded by a proxy)                           |
| R-ARCH-4       | ESLint `no-restricted-imports`                                                        |
| R-AUTH-1       | `tests/security/access.test.ts`, `tests/unit/config.test.ts`                          |
| R-AUTH-2 to 5  | `tests/security/oauth.test.ts`, `tests/unit/jwt-verifier.test.ts`                     |
| R-LOGIN-1 to 3 | `tests/security/oauth-login.test.ts` (controlled issuer that approves without a user) |
| R-MCP-1        | `tests/integration/tools.test.ts` (v2 and pinned v1 clients)                          |
| R-MCP-2        | `tests/security/http.test.ts`                                                         |
| R-SEC-1, 2, 3  | `tests/security/http.test.ts`; logs also in the Docker run                            |
| R-SEC-4        | `tests/unit/config.test.ts`, `tests/security/oauth.test.ts`                           |
| R-OPS-1        | Exit codes and `/readyz` in the integration suites, Docker run                        |
| R-OPS-2        | `scripts/docker-acceptance.sh`                                                        |

## Milestones

- **A:** implemented and validated locally and in Docker.
- **B:** real sign-ins by two users passed against the local public profile on 2026-12-31, including refresh token rotation.
- **C:** deployed on 2026-12-31 and checked from outside the host. Claude acceptance is partial: the repeated save is `NOT_RUN` and
  some approval prompts were not reported.
