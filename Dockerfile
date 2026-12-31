# syntax=docker/dockerfile:1

# Node is pinned by exact version and digest. scripts/check-node-pin.ts verifies that this file, the CI workflow and the
# running Node all agree.
FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS base
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false

# Development toolbox: the source is mounted; dependencies and data live in named volumes that inherit this ownership.
FROM base AS dev
WORKDIR /work
RUN mkdir -p /work/node_modules /data && chown -R node:node /work /data
USER node
CMD ["sleep", "infinity"]

FROM base AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --prefer-offline
COPY tsconfig.json tsconfig.build.json ./
COPY apps apps
COPY packages packages
COPY fixtures fixtures
COPY scripts scripts
RUN npm run build

# MCP client for the demo and the Docker acceptance run. It gets test tokens only, never the service credential.
FROM build AS demo
USER node
ENTRYPOINT ["node", "dist/scripts/demo-client.js"]

FROM build AS production-dependencies
RUN npm prune --omit=dev --no-audit

FROM base AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-dependencies /app/package.json ./
COPY --from=production-dependencies /app/node_modules node_modules
COPY --from=build /app/dist/packages dist/packages

# Files for a host without Docker, exported by deploy/build-release.sh. Dependencies are plain JavaScript.
FROM scratch AS release
COPY --from=runtime /app/package.json ./
COPY --from=runtime /app/node_modules node_modules
COPY --from=build /app/dist/packages dist/packages
COPY --from=build /app/dist/apps dist/apps
COPY --from=build /app/dist/fixtures dist/fixtures
COPY --from=build /app/dist/scripts/seed-project-owner.js /app/dist/scripts/read-project.js dist/scripts/

# The gateway image has no catalog fixture: every product it returns came from the backend over HTTP.
FROM runtime AS gateway
COPY --from=build /app/dist/apps/mcp dist/apps/mcp
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/apps/mcp/main.js"]

FROM runtime AS backend
COPY --from=build /app/dist/apps/mock-backend dist/apps/mock-backend
COPY --from=build /app/dist/fixtures dist/fixtures
COPY --from=build /app/dist/scripts/seed-project-owner.js /app/dist/scripts/read-project.js dist/scripts/
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3001
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3001/readyz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/apps/mock-backend/main.js"]
