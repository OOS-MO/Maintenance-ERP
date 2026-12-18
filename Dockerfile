# ============================================================
# OOS Maintenance ERP - production image (PART 13)
#
# Multi-stage:  frontend build (vite)  ->  /app/frontend/dist
#               backend deps + build    ->  /app/backend/dist + node_modules
# Runtime: node:20-slim + openssl (Prisma), backend dist + prisma CLI
#          + tsx (migrations / seed at container start), frontend/dist
#          served by the backend on the same port.
#
# Build:  docker build -t oos-maintenance-erp .
# Run:    see docker-compose.yml (app + postgres)
# ============================================================

# ---------- frontend build ----------
FROM node:20-slim AS frontend-build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build   # -> /app/frontend/dist

# ---------- backend dependencies ----------
FROM node:20-slim AS backend-deps
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci

# ---------- backend build ----------
FROM backend-deps AS backend-build
COPY backend/ ./
# tsconfig.build.json compiles ONLY src/ with a flat outDir (dist/index.js)
RUN node node_modules/typescript/lib/tsc.js -p tsconfig.build.json

# ---------- runtime ----------
FROM node:20-slim AS runtime
ENV NODE_ENV=production
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/backend

# backend: compiled output, runtime deps, prisma CLI + tsx for migrations/seed
COPY --from=backend-deps  /app/backend/node_modules ./node_modules
COPY --from=backend-build /app/backend/dist ./dist
COPY backend/package.json backend/prisma.config.ts ./
# src is kept for the seed entry point (tsx runs database/seeds/seed.ts,
# which re-exports backend/src/seed.ts)
COPY backend/src/ ./src/

# schema + migrations + seeds (prisma migrate deploy && seed at start)
COPY database/ /app/database/

# built frontend served by the backend (backend/dist -> ../../frontend/dist)
COPY --from=frontend-build /app/frontend/dist /app/frontend/dist

ENV HOST=0.0.0.0 PORT=4000 UPLOAD_DIR=/app/uploads
RUN mkdir -p /app/uploads
EXPOSE 4000

# start: migrate, seed (idempotent), serve
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy && node node_modules/tsx/dist/cli.mjs ../database/seeds/seed.ts && node dist/index.js"]
