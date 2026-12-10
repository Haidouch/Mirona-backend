#!/bin/sh
# Runs once, when the Postgres volume is created: one database and one login per service,
# so a service can only reach its own data (database-per-service).
set -eu

for service in auth profile schedule booking payment search; do
  password_var="$(echo "${service}" | tr '[:lower:]' '[:upper:]')_DB_PASSWORD"
  password="$(printenv "${password_var}")"
  psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER}" --dbname postgres <<SQL
CREATE ROLE ${service}_svc LOGIN PASSWORD '${password}';
CREATE DATABASE ${service}_db OWNER ${service}_svc;
REVOKE ALL ON DATABASE ${service}_db FROM PUBLIC;
SQL
done

# the extensions some services need are created by a superuser, ahead of their migrations
psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER}" --dbname schedule_db -c 'CREATE EXTENSION IF NOT EXISTS btree_gist;'
for extension in unaccent pg_trgm cube earthdistance; do
  psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER}" --dbname search_db -c "CREATE EXTENSION IF NOT EXISTS ${extension};"
done

# development only (docker-compose.dev.yml sets GRANT_CREATEDB=1, on its own volume): `prisma migrate dev`
# creates a throwaway "shadow" database, so the service logins may create databases, and template1 (which new
# databases are copied from) carries the extensions a non-superuser can't create, such as earthdistance
if [ "${GRANT_CREATEDB:-0}" = "1" ]; then
  for service in auth profile schedule booking payment search; do
    psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER}" --dbname postgres -c "ALTER ROLE ${service}_svc CREATEDB;"
  done
  for extension in btree_gist unaccent pg_trgm cube earthdistance; do
    psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER}" --dbname template1 -c "CREATE EXTENSION IF NOT EXISTS ${extension};"
  done
fi
