# API image. Runs the TypeScript sources with tsx: the workspace packages ship no build output.
FROM node:22-alpine
WORKDIR /app
RUN npm install --global pnpm@12.6.0

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/formula/package.json packages/formula/
# Dev dependencies stay: tsx runs the server and drizzle-kit runs the pre-deploy migration.
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@qrew/api..."

COPY packages/config packages/config
COPY packages/contracts packages/contracts
COPY packages/formula packages/formula
COPY apps/api apps/api

ENV NODE_ENV=production
WORKDIR /app/apps/api
USER node
# Free plan has no pre-deploy step: apply pending migrations (forward-only, idempotent) on start.
CMD ["sh", "-c", "node_modules/.bin/drizzle-kit migrate && exec node --import tsx src/server.ts"]
