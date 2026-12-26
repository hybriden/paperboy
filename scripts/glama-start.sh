#!/usr/bin/env sh
# Why: stdout is JSON-RPC, so Postgres logs to stderr and tsx runs without pnpm, which prints a banner.
set -eu
service postgresql start >&2
cd "$(dirname "$0")/../apps/mcp"
exec ./node_modules/.bin/tsx src/server.ts
