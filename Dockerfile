# syntax=docker/dockerfile:1.7
# Multi-stage Dockerfile for Briefline.
# Stage 1 installs deps + builds the Vite frontend.
# Stage 2 copies only the production artifacts and runs `npm start`.

ARG NODE_VERSION=22-alpine

# ---- Stage 1: build ------------------------------------------------------------
FROM node:${NODE_VERSION} AS builder

WORKDIR /app

# Install all deps (including devDeps needed for `vite build` + tsx).
COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund

# Copy sources and build the React frontend into dist/.
COPY . .
RUN npm run build

# Strip devDeps so the runtime image is smaller.
RUN npm prune --omit=dev

# ---- Stage 2: runtime ----------------------------------------------------------
FROM node:${NODE_VERSION} AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000

# Run as a non-root user for least-privilege defaults.
RUN addgroup -S app && adduser -S app -G app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/server ./server
COPY --from=builder /app/vite.config.ts ./vite.config.ts
COPY --from=builder /app/tsconfig.json ./tsconfig.json

# The SQLite file lives under /app/data; the Mailpit containers / Docker
# volumes should mount a host directory here so data persists across restarts.
RUN mkdir -p /app/data/avatars && chown -R app:app /app

USER app

EXPOSE 3000

# `npm start` runs `NODE_ENV=production tsx server.ts` which serves the built
# `dist/` and binds Express on $PORT.
CMD ["npm", "start"]
