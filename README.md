# Remote MCP Catalog Server

A TypeScript [Model Context Protocol](https://modelcontextprotocol.io) lab: a Streamable HTTP gateway with four tools in
front of a separate catalog service. It covers strict tool contracts, safe retries, per-user isolation and token
verification.

> **Status: deployed remote MCP server with OAuth, checked from outside its host on 2026-12-31.**
> Endpoint: `https://mcp-catalog.solidscripts.io/mcp`. Sign-in goes through Auth0 and only test users have accounts. Claude
> connected as a custom connector and used all four tools once, but its acceptance test is **not complete**: a repeated save
> was not made and not every approval prompt was reported. ChatGPT has not been tried.

All products, makers, prices, users and projects are fictional. The lab is independent and not affiliated with any
furniture company, assistant vendor or the MCP project.

| Check                                                | Status                                                                                    |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Domain, HTTP, isolation and idempotency tests        | Passed locally                                                                            |
| Token verification with controlled keys              | Passed locally with test keys                                                             |
| Docker acceptance                                    | Passed locally                                                                            |
| Hosted CI                                            | Passed; the exact run is in [docs/evidence.md](docs/evidence.md)                          |
| Live OAuth authorization-code sign-in                | Passed with Auth0, 2026-12-31                                                             |
| Public HTTPS endpoint, checked from outside the host | Passed, 2026-12-31                                                                        |
| Claude as a custom connector                         | Partial, 2026-12-31: sign-in, reads and one save; see [evidence](docs/evidence.md#claude) |

## Architecture

```mermaid
flowchart LR
  client[MCP client] -->|"POST /mcp + bearer token"| gateway
  subgraph host[Published on 127.0.0.1 only]
    gateway["MCP gateway<br/>tools, token checks, limits"]
  end
  subgraph private[Private network]
    backend["Mock backend<br/>catalog and projects"] --> db[(SQLite volume)]
  end
  gateway -->|"service credential + verified user"| backend
```

The gateway holds no catalog data. It verifies the caller's token, derives the user from it, and calls the backend with its
own credential. The caller's token is never forwarded. Details: [architecture](docs/architecture.md) and
[security](docs/security.md).

## Quickstart

This runs the lab on your own machine with local tokens. It does not use the public server.

You need Docker with Compose. Node is not needed on the host: every Node and npm command runs in a container with the pinned
version (24.24.0). The commands are the same in PowerShell and Bash.

```powershell
# 1. Development toolbox: the folder is mounted, node_modules and test databases stay in Docker volumes.
docker compose -f compose.dev.yaml up -d --build
docker compose -f compose.dev.yaml exec dev node --version
docker compose -f compose.dev.yaml exec dev npm ci

# 2. Local secrets, written to .secrets/ (ignored by Git, never printed).
docker compose -f compose.dev.yaml exec dev npm run setup:local

# 3. Start both services and run the demo client.
docker compose up -d --build --wait
docker compose run --rm demo
```

The gateway listens on `http://127.0.0.1:8931/mcp`. Set `GATEWAY_PORT` to use another port. Services listen on `0.0.0.0`
inside their containers, but only the gateway is published, only on `127.0.0.1`, and Host and Origin checks stay on.

Stop with `docker compose down`. Add `--volumes` only if you also want to delete the saved demo projects.

### Checks

```powershell
docker compose -f compose.dev.yaml exec dev npm run check             # everything below, in order
docker compose -f compose.dev.yaml exec dev npm run test:unit
docker compose -f compose.dev.yaml exec dev npm run test:integration
docker compose -f compose.dev.yaml exec dev npm run test:security
bash scripts/docker-acceptance.sh                                     # Git Bash or Linux; isolated project, cleans up
```

On a Linux host, the toolbox runs as UID 1000. If your user has another UID, steps that write to the mounted folder, such as
`build` and `setup:local`, need `exec --user "$(id -u)"`.

## The motivating request

> Find me a walnut sideboard under 180 cm wide for under $4,000.

```json
{
  "category": "sideboard",
  "material": "walnut",
  "width_lt_mm": 1800,
  "price_lt_minor": 400000,
  "currency": "USD",
  "availability": "in_stock",
  "limit": 5
}
```

"Under" is strict: the piece that is exactly 1800 mm wide and the one that costs exactly $4,000 are excluded, and so is an oak
piece with a walnut-coloured stain. "Up to" has its own fields (`width_lte_mm`, `price_lte_minor`). If nothing matches, the
result is empty and names filters worth relaxing; it never relaxes them itself.

## Tools

| Tool              | What it does                                                                                 | Scopes                           |
| ----------------- | -------------------------------------------------------------------------------------------- | -------------------------------- |
| `search_catalog`  | Filters, sorts and pages through the catalog; 5 results by default, 20 at most               | `catalog:read`                   |
| `get_product`     | Full specification of one piece, including sold ones                                         | `catalog:read`                   |
| `compare_items`   | 2–4 pieces side by side, with a pass or fail for each size or budget limit                   | `catalog:read`                   |
| `save_to_project` | Sets the quantity of one piece in the caller's wishlist project; not a purchase or a holding | `catalog:read`, `projects:write` |

- Unknown fields and contradictory limits are rejected.
- Sizes are integer millimetres and prices are USD cents, without tax, shipping or installation.
- `project_id` is optional when saving. Without it, the user's default project is used, and the result names it.
- `idempotency_key` makes retries safe: the same save returns its stored receipt, and a changed save with the same key is
  refused.

## Limits

- One backend instance with one SQLite file. The gateway is stateless, but storage is not distributed or highly available.
- Rate limits are kept in memory for each gateway process.
- The adversarial catalog text test shows that the server treats it as data. It does not show how a model will react to it.
- No tool lets the assistant view or remove the pieces in a project. It sees only the summary that a save returns.
- The public server is a single small host without monitoring, scheduled backups or an availability promise.
- Tool annotations are hints for clients, not proof that a person approved a save.
- No performance figures are claimed; none were measured.

Possible next steps: viewing, replacing or removing saved pieces, room cost summaries, product images, richer search and in-chat
widgets.

## Documentation

- [Architecture](docs/architecture.md) and [security](docs/security.md)
- [Connecting a client](docs/client-connection.md)
- [Deployment](docs/deployment.md), with templates in [`deploy/`](deploy)
- [Demo runbook](docs/demo-runbook.md)
- [Evidence](docs/evidence.md) and [build report](BUILD_REPORT.md)
- [Requirements, plan and validation](specs/2026-12-30-remote-mcp-catalog-server/requirements.md)

## License

[MIT](LICENSE). Copyright (c) 2026 Juan Pablo Gonzalez Camera.
