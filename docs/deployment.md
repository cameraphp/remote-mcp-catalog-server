# Deployment

Release `d9156a7` has run at `https://mcp-catalog.solidscripts.io/mcp` since 2026-12-31. This is the manual procedure that was used.
There is no automatic deployment. Results: [evidence](evidence.md#public-server).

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

Take the issuer and subject from a verified token; `scripts/oauth-login.ts` writes them to a private file. On the host, run the seeding
script as the backend user, with the backend's settings and that file (`OWNER_ISSUER` and `OWNER_SUBJECT`):

```bash
systemd-run --wait --pipe --collect -p User=remote-mcp-catalog-backend -p WorkingDirectory=/opt/remote-mcp-catalog/current \
  -p EnvironmentFile=/etc/remote-mcp-catalog/backend.env -p EnvironmentFile=/run/remote-mcp-catalog-owner.env \
  -E DB_PATH=/var/lib/remote-mcp-catalog/catalog.sqlite \
  /opt/remote-mcp-catalog/node/bin/node dist/scripts/seed-project-owner.js
rm /run/remote-mcp-catalog-owner.env
```

It prints only the project ID. Repeat it for each test user, so that users never share a project. `read-project.js` with `-E PORT=3001`
shows what is stored.

## Go live

The files in `deploy/` are templates. Replace every `__NAME__` on the server, not in this repository.

1. Run `bash deploy/build-release.sh` on a commit with green CI. It writes an archive and its SHA-256 to `release/`.
2. On the host, put the official Node binary of the pinned version in `/opt/remote-mcp-catalog/node`, unpack the archive into
   `/opt/remote-mcp-catalog/releases/<commit>` and point the `current` link at it. Compare checksums before unpacking.
3. Create one system user without login for each service. Write the secrets to root-only files in `/etc/remote-mcp-catalog`.
4. Install `remote-mcp-catalog-backend.service`, then `remote-mcp-catalog-gateway.service`. The limits in use are 96 MB for the
   backend and 128 MB for the gateway. The gateway exits with a clear message if a setting is unsafe or incomplete. Check `/readyz` on
   loopback.
5. Install the HTTP part of `nginx-site.conf.template`, run `nginx -t` and reload. Wait until every public resolver returns the new
   name, then request the certificate, first with `--dry-run`:

   ```bash
   certbot certonly --webroot -w /var/www/mcp-catalog.solidscripts.io --cert-name mcp-catalog.solidscripts.io \
     -d mcp-catalog.solidscripts.io --deploy-hook 'systemctl reload nginx'
   ```

6. Install the whole nginx file, run `nginx -t` and reload. Test the renewal with
   `certbot renew --cert-name mcp-catalog.solidscripts.io --dry-run --no-random-sleep-on-renew`.
7. On a shared host, compare every other site and the free memory with a baseline after each reload.
8. Check that `/mcp` without a token answers 401 with both scopes and a metadata URL, and that the metadata names the exact
   `/mcp` URL. Do not block Anthropic's
   [outbound addresses](https://platform.claude.com/docs/en/api/ip-addresses); Claude calls the server from there.
9. From another machine, run the remote check with a short-lived token in a private file, then the phases of `scripts/live-check.ts`:

   ```bash
   REMOTE_MCP_URL=https://mcp-catalog.solidscripts.io/mcp REMOTE_MCP_TOKEN_FILE=/private/token npm run smoke:remote
   ```

10. Continue with [the client checks](client-connection.md).

## Operate

- **Restart:** `systemctl restart remote-mcp-catalog-backend` or `-gateway`. Both stop cleanly, and saved projects stay in
  `/var/lib/remote-mcp-catalog`.
- **Logs:** `journalctl -u remote-mcp-catalog-gateway -u remote-mcp-catalog-backend` and
  `/var/log/nginx/mcp-catalog.solidscripts.io.*.log`.

### Back up

There is no scheduled backup. The backend must be stopped, because recent changes can still be in the `-wal` file:

```bash
systemctl stop remote-mcp-catalog-backend
(umask 077; tar -czf /var/backups/remote-mcp-catalog-backup.tar.gz -C /var/lib remote-mcp-catalog)
systemctl start remote-mcp-catalog-backend
```

The archive holds user identifiers and notes, so keep it private. To restore, stop the backend, replace the folder with the archived one
and keep its owner and mode.

### Roll back

Keep the previous folder in `releases/` when you install a new one. There are no schema migrations yet; back up before a change that adds
one.

```bash
ln -sfn releases/<previous commit> /opt/remote-mcp-catalog/current
systemctl restart remote-mcp-catalog-backend remote-mcp-catalog-gateway
```

`d9156a7` is the first release, so there is no earlier one to return to.

### Remove

The site goes first, so that nginx never points at a stopped service. This deletes the saved projects.

```bash
rm /etc/nginx/sites-enabled/mcp-catalog.solidscripts.io
nginx -t && systemctl reload nginx
certbot delete --cert-name mcp-catalog.solidscripts.io
systemctl disable --now remote-mcp-catalog-gateway remote-mcp-catalog-backend
rm /etc/systemd/system/remote-mcp-catalog-{gateway,backend}.service
systemctl daemon-reload
userdel remote-mcp-catalog-gateway; userdel remote-mcp-catalog-backend
rm -r /opt/remote-mcp-catalog /etc/remote-mcp-catalog /var/lib/remote-mcp-catalog /var/www/mcp-catalog.solidscripts.io
rm /var/log/nginx/mcp-catalog.solidscripts.io.*
```

Then remove the connector in Claude, the DNS record `mcp-catalog`, and in Auth0 the two applications, the API and the test users.
