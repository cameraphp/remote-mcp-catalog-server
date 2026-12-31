# Deployment preparation

Nothing is deployed. This is the manual procedure for Milestone C. There is no automatic deployment.

## Needed first

- The host name `mcp-catalog.solidscripts.io` pointing to the approved host, with port 443 reachable.
- A Linux host with systemd and nginx, and room for two small Node processes and one SQLite file.
- An authorization server with authorization code + PKCE (S256) that issues JWT access tokens for the exact audience
  `https://mcp-catalog.solidscripts.io/mcp`, with the scopes `catalog:read` and `projects:write`, and a registered client.

## Rehearse the public profile locally

`compose.public.yaml` runs the strict public settings on loopback, with the real issuer:

```powershell
docker compose -f compose.dev.yaml exec dev npm run setup:local -- public
$env:OAUTH_ISSUER = "https://<issuer>/"
docker compose -f compose.public.yaml up -d --build --wait
```

The gateway then listens on `http://127.0.0.1:8933/mcp` and accepts only tokens for the public resource URL.

## Gateway settings

| Variable              | Value                                                                     |
| --------------------- | ------------------------------------------------------------------------- |
| `DEPLOYMENT`          | `public` (the default)                                                    |
| `AUTH_MODE`           | `oauth`                                                                   |
| `MCP_RESOURCE_URL`    | The exact public URL, ending in `/mcp`                                    |
| `OAUTH_ISSUER`        | The issuer exactly as in its metadata, including any trailing slash       |
| `OAUTH_ALGORITHMS`    | For example `RS256`                                                       |
| `OAUTH_DISCOVERY_URL` | Only if the metadata is not at a standard location                        |
| `ALLOWED_HOSTS`       | The public host name, plus `127.0.0.1` for local health checks            |
| `ALLOWED_ORIGINS`     | Empty, or exact browser origins                                           |
| `TRUSTED_PROXY_HOPS`  | Number of proxies in front of the gateway                                 |
| `BACKEND_URL`         | Private address of the backend                                            |
| `SERVICE_CREDENTIAL`  | New random secret of at least 32 characters, shared only with the backend |

Backend: `DB_PATH` on persistent storage, `SERVICE_CREDENTIAL`, a new `CURSOR_SECRET`, and no `SEED_FIXTURE_PROJECTS`. Do not
publish its port. Run exactly one instance.

`compose.yaml` is only for the local demo. It uses static tokens and must not be used for a public host.

## Give a test user a project

Take the issuer and subject from a verified token; `scripts/oauth-login.ts` writes them to a private file. Next to the backend, as
its user and with its settings plus `OWNER_ISSUER` and `OWNER_SUBJECT`:

```bash
node dist/scripts/seed-project-owner.js
```

It prints only the project ID. Repeat it for each test user, so that users never share a project.

## Go live

The files in `deploy/` are templates. Replace every `__NAME__` on the server, not in this repository.

1. Run `bash deploy/build-release.sh` on a commit with green CI. It writes an archive and its SHA-256 to `release/`.
2. On the host, put the official Node binary of the pinned version in `/opt/remote-mcp-catalog/node`, unpack the archive into
   `/opt/remote-mcp-catalog/releases/<commit>` and point the `current` link at it. Compare checksums before unpacking.
3. Create one system user without login for each service. Write the secrets to root-only files in `/etc/remote-mcp-catalog`.
4. Install `remote-mcp-catalog-backend.service`, then `remote-mcp-catalog-gateway.service`. The gateway exits with a clear message
   if a setting is unsafe or incomplete. Check `/readyz` on loopback.
5. Install the HTTP part of `nginx-site.conf.template`, request the certificate with the webroot method, then install the whole
   file. Run `nginx -t` before each reload.
6. Check that `/mcp` without a token answers 401 with both scopes and a metadata URL, and that the metadata names the exact
   `/mcp` URL.
7. From another machine, run the remote check with a short-lived read token in a private file:

   ```bash
   REMOTE_MCP_URL=https://mcp-catalog.solidscripts.io/mcp REMOTE_MCP_TOKEN_FILE=/private/token npm run smoke:remote
   ```

   It prints a redacted record. It has only been run against loopback so far.

8. Continue with [the client checks](client-connection.md).

## Operate

- **Restart:** both services stop cleanly on SIGTERM. Saved projects and receipts stay in `/var/lib/remote-mcp-catalog`.
- **Back up:** stop the backend and copy that folder, including any `-wal` file.
- **Roll back:** point `current` at the previous release folder and restart both services. There are no schema migrations yet; back
  up before a change that adds one.
- **Remove:** stop and delete the services, the nginx site, the certificate, the users and the folders above, then the DNS record
  and the clients at the authorization server.
