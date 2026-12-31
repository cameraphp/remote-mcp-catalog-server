# Demo runbook

A 3–5 minute walkthrough in English. Do the preparation off screen, and never show `.secrets/`, environment variables or
browser sign-in pages.

## Preparation

```powershell
docker compose -f compose.dev.yaml up -d --build
docker compose -f compose.dev.yaml exec dev npm ci
docker compose -f compose.dev.yaml exec dev npm run setup:local
docker compose up -d --build --wait
docker compose run --rm demo
```

Use one PowerShell window for commands and an editor for the README and `packages/contracts/tools.ts`.

## Walkthrough

1. **What it is (30 s).** Show the README status box. "This is an MCP server for a fictional furniture catalog. This demo
   runs locally. The same gateway is also deployed with OAuth, and the box says what was checked there."
2. **Two services (30 s).** `docker compose ps`. "Only the gateway has a port, and only on this machine. The catalog service
   is private."
3. **The workflow (90 s).** `docker compose run --rm demo`. Point at:
   - the strict search: pieces at exactly 180 cm or $4,000 are left out;
   - the comparison, which names each failed limit instead of picking a winner;
   - the save to the default project, and the retry that changes nothing;
   - the conflict when a key is reused, the other user's refusal, and the read-only token's refusal.
4. **Stored state (30 s).**

   ```powershell
   docker compose restart backend
   docker compose exec backend node dist/scripts/read-project.js designer-a
   ```

   "The saved line and its audit count survive a restart."

5. **An honest failure (30 s).**

   ```powershell
   docker compose stop backend
   docker compose run --rm --no-deps demo backend-down
   docker compose up -d --wait
   ```

   "The gateway has no copy of the catalog, so it says the backend is unavailable and whether a retry is safe."

6. **Evidence and next steps (30 s).** Show `docs/evidence.md`. "The token rules are tested with controlled keys and
   with real sign-ins. The Claude test is only partly done, and the file says which part is missing."

Each demo run uses a new key, so the project revision keeps growing. To start clean, run `docker compose down --volumes`, which
deletes the saved demo projects.
