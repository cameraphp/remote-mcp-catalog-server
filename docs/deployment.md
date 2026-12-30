# Deployment preparation

Nothing is deployed. This is the manual checklist for Milestone C, after a target, its cost and an authorization server have
been approved. There is no automatic deployment.

## Needed first

- A dedicated host name with a valid certificate on port 443, for example `https://<approved-host>/mcp`.
- A host that runs containers and offers a persistent volume. A sleeping sandbox or a temporary tunnel is not durable hosting.
- An authorization server with authorization code + PKCE (S256) that issues JWT access tokens for the exact `/mcp` audience,
  with the scopes `catalog:read` and `projects:write`, and a registered client.

## Gateway settings

| Variable              | Value                                                                     |
| --------------------- | ------------------------------------------------------------------------- |
| `DEPLOYMENT`          | `public` (the default)                                                    |
| `AUTH_MODE`           | `oauth`                                                                   |
| `MCP_RESOURCE_URL`    | The exact public URL, ending in `/mcp`                                    |
| `OAUTH_ISSUER`        | The issuer exactly as in its metadata, including any trailing slash       |
| `OAUTH_ALGORITHMS`    | For example `RS256`                                                       |
| `OAUTH_DISCOVERY_URL` | Only if the metadata is not at a standard location                        |
| `ALLOWED_HOSTS`       | The public host name, plus any name the platform's health check uses      |
| `ALLOWED_ORIGINS`     | Empty, or exact browser origins                                           |
| `TRUSTED_PROXY_HOPS`  | Number of proxies in front of the gateway                                 |
| `BACKEND_URL`         | Private address of the backend                                            |
| `SERVICE_CREDENTIAL`  | New random secret of at least 32 characters, shared only with the backend |

The container health check calls `127.0.0.1`, so add that name to `ALLOWED_HOSTS` when you use it.

Backend: `DB_PATH` on the persistent volume, `SERVICE_CREDENTIAL`, a new `CURSOR_SECRET`, and no `SEED_FIXTURE_PROJECTS`. Do not
publish its port. Run exactly one instance.

`compose.yaml` is for the local demo. It uses static tokens and must not be used for a public host.

## Give a test user a project

Take the issuer and subject from a verified token. In the backend container, with `OWNER_ISSUER` and `OWNER_SUBJECT` set:

```bash
node dist/scripts/seed-project-owner.js
```

It prints only the project ID. Repeat it for each test user, so that users never share a project.

## Go live

1. Build the `gateway` and `backend` images from a commit with green CI, and tag them with that commit.
2. Start the backend, then the gateway. The gateway exits with a clear message if a setting is unsafe or incomplete.
3. Check that `/readyz` answers 200, that `/mcp` without a token answers 401 with a metadata URL, and that the metadata names
   the exact `/mcp` URL.
4. From another machine, run the remote check with a short-lived read token in a private file:

   ```bash
   REMOTE_MCP_URL=https://<approved-host>/mcp REMOTE_MCP_TOKEN_FILE=/private/token npm run smoke:remote
   ```

   It prints a redacted record. It has only been run against loopback so far.

5. Continue with [the client checks](client-connection.md).

## Operate

- **Restart:** both services stop cleanly on SIGTERM. Saved projects and receipts stay on the volume.
- **Back up:** stop the backend and copy the volume, including any `-wal` file.
- **Roll back:** start the previous image tags. There are no schema migrations yet; back up before a change that adds one.
- **Remove:** stop and delete the containers, revoke the client at the authorization server, delete the secrets, then delete
  the volume when its data is no longer needed.
