# sine backend for Railway (or any container host). No build step: tsx runs the TypeScript.
FROM node:26-slim
WORKDIR /app

# Dev dependencies are installed too: tsx (the runtime) is one of them.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json openapi.json ./
COPY src ./src
COPY scripts ./scripts
# Applied on startup.
COPY migrations ./migrations
# Recorded CoinGecko, Phoenix and model responses: offline fallback and the demo's dip replay.
COPY fixtures ./fixtures
# Tests ship too, so test/postgres.test.ts can run in place against the real database
# (railway ssh, then TEST_DATABASE_URL=$DATABASE_URL npx vitest run test/postgres.test.ts).
COPY vitest.config.ts ./
COPY test ./test

ENV NODE_ENV=production
EXPOSE 8787
# tsx directly (not npm start) so SIGTERM reaches the service and it closes the pool cleanly.
CMD ["node_modules/.bin/tsx", "src/index.ts"]
