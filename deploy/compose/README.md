# Aster on the shared VPS

The shared runner tracks main and calls deploy/compose/install-service. The
first deploy starts fresh. Accounts, sessions, saves and feed history from
Cloudflare are not imported. The old stores stay intact. Subsequent deployments
back up the local database and apply pending migrations.

## Image publishing and deployment

Store GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Infisical prod root (/).
The launcher uses ~/.config/aster/reader.cred (systemd encrypted) and passes only
OAuth values and optional CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_TOKEN over stdin.
Without both AI settings the reader still ingests news. The retired Neon connection settings stay isolated in the separate aster-neon project.
Keep the callback at https://aster.chan179.com/auth/callback.

GitHub Actions tests and builds the container, then checks the running image
with disposable SQLite data. Pushes and manual runs on main publish
`ghcr.io/chandra179/aster:<commit-sha>` using the workflow token. Pull requests
only build and test. Runtime secrets remain on the VPS.

For private images, log in once as the deployment user using a GitHub classic
token with read:packages and access to the Aster package.

```sh
install -d -m 700 "$HOME/.config/containers"
podman login --authfile "$HOME/.config/containers/auth.json" ghcr.io
```

The installer pulls the exact commit and verifies its revision label before
touching the service. The runner retries if the image is still building.
Failed health checks trigger an attempt to restart the previous image.
Database rollback is manual to preserve new writes.

After the runner deploys main, allow time for feeds to refill. Check the local
API before moving the domain. Disable the old Worker triggers at cutover.

```sh
systemctl --user is-active aster.service
curl -fsS http://127.0.0.1:8500/ready
curl -fsS -o /dev/null http://127.0.0.1:8500/reads.json
curl -fsS -o /dev/null http://127.0.0.1:8500/api/news
```

## Routing and operations

Install only the Aster site from the infra checkout on the existing loopback Caddy listener.

```sh
sudo install -m 644 ~/work/infra/caddy/sites/aster.caddy /etc/caddy/sites/aster.caddy &&
sudo -u caddy caddy validate --config /etc/caddy/Caddyfile &&
sudo systemctl reload caddy &&
curl -fsS -H 'Host: aster.chan179.com' http://127.0.0.1:8080/ready
```

Replace the Worker custom domain with a route to the existing Cloudflare Tunnel
at http://127.0.0.1:8080 preserving Host. Keep the original hostname for browser
state and cookies. Check the public endpoints again. Leave Worker triggers off.
After accepting new writes, reconcile SQLite changes before any rollback to D1.

The container runs with a 0.5 CPU and 512 MiB limit. The SQLite volume lives in
~/.local/share/aster. Daily and pre-deploy snapshots share a 14-snapshot retention
window in ~/.local/share/aster-backups. Arrange encrypted off-host copies separately.
Restore with the service stopped, preserving the entire old data directory including
WAL files and placing the verified snapshot alone in a fresh directory as aster.db.
Check journalctl --user -u aster.service and systemctl --user list-timers.
Use the shared deploy runner for future updates. make deploy still targets Cloudflare.
