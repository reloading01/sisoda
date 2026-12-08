FROM node:24-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/sdk/package.json packages/sdk/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

FROM base AS build
RUN npm ci
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build -w @sisoda/shared && npm run build -w @sisoda/api

FROM base AS runtime
ENV NODE_ENV=production PATH=/app/node_modules/.bin:$PATH
RUN npm ci --omit=dev -w @sisoda/shared -w @sisoda/api && npm cache clean --force
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/prisma apps/api/prisma
COPY apps/api/prisma.config.ts apps/api/
COPY apps/api/data apps/api/data
WORKDIR /app/apps/api
USER node
EXPOSE 3000
CMD ["sh", "-c", "prisma migrate deploy && exec node dist/main.js"]
