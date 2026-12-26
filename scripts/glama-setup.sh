#!/usr/bin/env sh
set -eu
service postgresql start
runuser -u postgres -- psql -c "CREATE ROLE paperboy LOGIN PASSWORD 'paperboy'"
runuser -u postgres -- createdb -O paperboy paperboy
DATABASE_URL=postgresql://paperboy:paperboy@localhost:5432/paperboy \
  ALLOW_DEMO_CREDENTIALS=true pnpm --filter @paperboy/db seed
service postgresql stop
