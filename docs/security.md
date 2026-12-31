# Security

## Authentication modes

**`local_bearer`** maps generated static tokens to synthetic users. It works only with `DEPLOYMENT=local` and loopback host
names. It exercises the application's access rules. It is not OAuth.

**`oauth`** makes the gateway an OAuth resource server. An external authorization server signs users in and issues tokens; this
project contains no login, token or registration endpoint. At startup the gateway reads the issuer's metadata and refuses to
start if the issuer differs, PKCE with S256 is missing, or an endpoint is not HTTPS. For each token it checks:

- signature, against the issuer's key set, with an explicit list of asymmetric algorithms;
- issuer, expiry, not-before, and an audience equal to the exact `/mcp` URL;
- that it is an access token: type `at+jwt` by default, and none of the claims that only ID tokens carry;
- a subject. The user is issuer + subject, never the client ID.

`OAUTH_REQUIRE_AT_JWT=false` relaxes only the type check, for issuers that label access tokens `JWT`.

These rules are tested with controlled keys, and with real Auth0 tokens against the gateway on loopback
and at its public address ([evidence](evidence.md)).

`scripts/oauth-login.ts` is a test client, not part of the server. It keeps tokens in `.secrets/`, which Git ignores.

## Scopes

| Scope            | Protects                                                                         |
| ---------------- | -------------------------------------------------------------------------------- |
| `catalog:read`   | Every tool                                                                       |
| `projects:write` | `save_to_project`, in addition to `catalog:read`                                 |
| `projects:read`  | Only the private backend endpoint used for verification; never advertised to MCP |

A missing or invalid token gets 401, and that challenge names both advertised scopes so that a sign-in asks for them. Reading still
needs only `catalog:read`. A valid token without the needed scope gets 403 with all scopes for that operation, before
the tool runs. The backend checks scopes again.

The resource metadata is served at `/.well-known/oauth-protected-resource/mcp` and at the root fallback. Its URLs come from
configuration, never from request headers.

## Threats and answers

| Threat                              | Answer                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Acting as another user              | Identity comes only from the token; identity fields and headers from callers do nothing                                 |
| Probing for other users' projects   | Missing and foreign projects give the same answer                                                                       |
| Token meant for another service     | Exact audience check; the token is not forwarded                                                                        |
| Direct calls to the backend         | Private network, no host port, service credential compared in constant time                                             |
| DNS rebinding and hostile web pages | Host allowlist and exact Origin allowlist                                                                               |
| Duplicate saves after a lost answer | Required idempotency key and stored receipts                                                                            |
| Tampered cursors                    | HMAC signature, revision and filter binding                                                                             |
| SQL injection                       | Bound parameters; column names come from constants                                                                      |
| Instructions hidden in catalog text | Length limits, quoted and labelled as data; no tool runs anything from it                                               |
| Floods and slow requests            | Rate, body, header and time limits                                                                                      |
| Secrets in logs                     | Only named fields are logged; users appear as a keyed hash that changes on restart, and refusals as a fixed reason code |
| Unsafe public configuration         | Public is the default profile, and startup fails on anything incomplete                                                 |

## Remaining limits

- The service credential is powerful and static. Rotating it means restarting both services.
- Rate limits are per process and lost on restart. The nginx site adds its own limit per client address.
- The gateway and its access log keep no client address. The nginx error log of the site does, for refused or failed requests.
- The public server shares its host with other software. Each service has its own user, a memory limit and systemd hardening, but not
  a separate machine.
- Tokens are verified locally, so a revoked token works until it expires. Use short lifetimes.
- New signing keys are picked up with a 30-second cooldown between key set requests.
- Set `TRUSTED_PROXY_HOPS` to the exact number of proxies. Otherwise addresses in the limits are wrong or can be forged.
- There has been no external security review or penetration test.
