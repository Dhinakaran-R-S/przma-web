# ─────────────────────────────────────────────────────────────────────
# przma-web production Dockerfile — Next.js standalone output build.
#
# Standard three-stage pattern: install deps, build (produces
# .next/standalone — a self-contained server bundle with only the
# node_modules actually needed at runtime), then copy just that
# standalone output into a slim final image. Alpine is fine here,
# unlike the backend's Dockerfile — this app has no Rust NIF
# dependencies, just plain JS/TS.
# ─────────────────────────────────────────────────────────────────────

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Real values get passed at container run time via the same env vars
# already used in .env.local (NEXT_PUBLIC_PRZMA_API_URL etc.) — these
# ARG/ENV lines exist only so `next build` doesn't fail on missing
# NEXT_PUBLIC_* vars; NEXT_PUBLIC_ values are baked in at BUILD time in
# Next.js, not read at runtime, so the real deployment values must be
# supplied as --build-arg at image build time, not just at `docker run`.
ARG NEXT_PUBLIC_PRZMA_API_URL
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_KEYCLOAK_URL
ARG NEXT_PUBLIC_KEYCLOAK_REALM
ARG NEXT_PUBLIC_KEYCLOAK_CLIENT_ID
ARG NEXT_PUBLIC_PZDB_SYNC_BACKEND
ARG NEXT_PUBLIC_PZDB_BLOB_BACKEND
ARG NEXT_PUBLIC_PZDB_GRAPHQL_BACKEND
ENV NEXT_PUBLIC_PRZMA_API_URL=${NEXT_PUBLIC_PRZMA_API_URL} \
    NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} \
    NEXT_PUBLIC_KEYCLOAK_URL=${NEXT_PUBLIC_KEYCLOAK_URL} \
    NEXT_PUBLIC_KEYCLOAK_REALM=${NEXT_PUBLIC_KEYCLOAK_REALM} \
    NEXT_PUBLIC_KEYCLOAK_CLIENT_ID=${NEXT_PUBLIC_KEYCLOAK_CLIENT_ID} \
    NEXT_PUBLIC_PZDB_SYNC_BACKEND=${NEXT_PUBLIC_PZDB_SYNC_BACKEND} \
    NEXT_PUBLIC_PZDB_BLOB_BACKEND=${NEXT_PUBLIC_PZDB_BLOB_BACKEND} \
    NEXT_PUBLIC_PZDB_GRAPHQL_BACKEND=${NEXT_PUBLIC_PZDB_GRAPHQL_BACKEND}
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/public ./public
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static

EXPOSE 3000
ENV PORT=3000 HOSTNAME=0.0.0.0

CMD ["node", "server.js"]
