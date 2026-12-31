# Connecting a client

## Local, tested

- `docker compose run --rm demo` uses the official v2 client and negotiates protocol 2026-07-28.
- The integration tests also use the pinned v1 client (`@modelcontextprotocol/sdk` 1.32.3) with a 2025 protocol version.

Any other client that can send a fixed `Authorization` header can use `http://127.0.0.1:8931/mcp` with a token from
`.secrets/client.env`. Keep that file off screen recordings. MCP Inspector should work this way, but it has not been tested
here.

A header that you set by hand proves that the tools work. It does not prove OAuth or that an assistant can connect.

## Test sign-in client

`scripts/oauth-login.ts` signs a test user in through a real browser and stores the token for the other scripts. Put
`OAUTH_ISSUER` and `OAUTH_CLIENT_ID` (a public native client with the callback `http://127.0.0.1:8941/callback`) in
`.secrets/oauth.env`, then:

```powershell
docker compose -f compose.dev.yaml run --rm --service-ports login login user1 catalog:read projects:write offline_access
docker compose -f compose.dev.yaml run --rm login refresh user1
```

It prints the sign-in address, then the token's issuer, audience, scopes, header type and expiry. The browser has
15 minutes to answer.

`scripts/live-check.ts` then uses the stored tokens against a running gateway: `writer`, `replay`, `reader`, `other-user` and
`rejected`. It reads the address from `MCP_URL` and prints no token, user or project ID.

## Claude — PASSED, 2026-12-31

Sign-in, the four tools, search, details, a comparison and two saves in two chats worked. The owner reported that Claude asked for
approval of every tool call. Results and gaps: [evidence](evidence.md#claude).

To connect:

1. Read the current [connector authentication guide](https://claude.com/docs/connectors/building/authentication).
2. Register a client with the authorization server. Use the redirect URI from that guide or from the connector screen.
3. Add the custom connector with the exact `/mcp` URL and the client details. The client ID and secret fields are not a place
   for a static API token. These settings cannot be edited later; remove the connector and add it again.
4. Sign in as a test user who has a project (see [deployment](deployment.md#give-a-test-user-a-project)).
5. Run search, details, compare and an approved save. Repeat the save in a new chat and check what was stored.
6. Record what the client actually asked the user to approve.

## ChatGPT — NOT_RUN

Optional, with the same requirements. Availability of custom MCP servers and of write actions depends on the plan and
workspace; check the [current help page](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).
If the account cannot run writes, record `BLOCKED_CLIENT_CAPABILITY` for writes. That is not a server failure.

One client working says nothing about another. Each needs its own dated result.
