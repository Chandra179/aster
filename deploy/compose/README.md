# Aster production

Full's restricted runner expects a clean main checkout at `~/work/aster`.
The release workflow builds one commit-labelled image for three rootless
Podman processes. Caddy forwards the public hostname to 127.0.0.1:8500.
The API serves web/dist and binds to 0.0.0.0:8080 inside its container.

## Secret scopes

Create read-only Infisical credentials per service, with each path specified
as a separate scope. Use only the Aster project and prod environment.

| Unit | Paths | Settings |
| --- | --- | --- |
| api | /shared and /api | DATABASE_URL, LISTEN_ADDR and PUBLIC_URL. GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET enable sign-in. OPEN_LIBRARY_EMAIL is optional. |
| scheduler | /shared and /scheduler | DATABASE_URL. JOB_SOURCES, JOOBLE_API_KEY and OPENWEBNINJA_API_KEY are optional. |
| migrator | /migrator | DATABASE_DIRECT_URL only |

Keep runtime and migration roles separate. The runtime needs CONNECT, TEMP,
schema USAGE, DML on content and account tables, and sequence usage. Grant
default privileges for objects created by the migration owner in each app
schema. Keep the migration ledger private.

Provision the user-scoped systemd encrypted credential named infisical at
`~/.config/aster/<unit>.cred` for each unit. Keep plaintext out of the
checkout, Podman settings, shell history and environment files. Renew the
90-day credentials before expiry. Check replacement access under the user
manager before revoking previous credentials. Secrets refresh at restart.

## Operation

The installer checks all scopes before changing the image tag, runs the
one-shot migrator, verifies /ready through Caddy, then starts one scheduler.
Use additive migrations. Image rollback cannot undo PostgreSQL changes.
Keep SQLite releases separate from the Go rollback chain.

Inspect with `systemctl --user status aster@api aster@scheduler` and
`podman stats --no-stream`. Check the public URL and provider freshness
after rollout. A successful readiness response only verifies database access.
