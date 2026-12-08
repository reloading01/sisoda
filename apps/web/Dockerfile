FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/sdk/package.json packages/sdk/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# The web build needs no install scripts; native tool binaries come from optional platform packages.
RUN npm ci --ignore-scripts --include-workspace-root --workspace @sisoda/shared --workspace @sisoda/web
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm run build -w @sisoda/shared && npm run build -w @sisoda/web

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
