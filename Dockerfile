# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS app
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates wget \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@9.12.0
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile

ARG VITE_WEB_URL=
# Why: Never add VITE_PREVIEW_SECRET: Vite inlines it into public JS, and anyone could then read every draft.
ENV VITE_API_URL=/ \
    VITE_WEB_URL=${VITE_WEB_URL}
RUN pnpm --filter @paperboy/web build \
  && pnpm --filter @paperboy/admin build
RUN find apps/admin/dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.json' -o -name '*.webmanifest' \) \
    -exec gzip -k -9 {} +
ENV ADMIN_DIST_DIR=/app/apps/admin/dist
RUN mkdir -p /app/uploads
ENV NODE_ENV=production
# Why: The image still runs as root; a switch to the node user needs the uploads volume and Next's cache path re-owned first.
EXPOSE 8091 8092
CMD ["pnpm", "--filter", "@paperboy/api", "start"]
