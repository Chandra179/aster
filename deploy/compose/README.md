# Aster on the shared VPS

[Full](https://github.com/Chandra179/full/blob/main/deploy/vps/operations.md#github-actions-deployments)
owns the shared deployment runner, Caddy and tunnel. Aster owns its image,
installer, SQLite migrations and backups. Inside the container, the Node
adapter runs the shared handlers in `worker/src` and schedules feed updates.
SQLite holds the feed cache and user data. Keep former Worker triggers off
and preserve the old Cloudflare stores separately.

## Production deployment

1. Follow Full's [host checks](https://github.com/Chandra179/full/blob/main/deploy/vps/README.md)
   and runner setup. Use a clean checkout of `main` at `~/work/aster`, the
   restricted command `actions-deploy-v1 aster` and Full's `aster.actions`
   marker. Confirm the [Aster site](https://github.com/Chandra179/full/blob/main/deploy/vps/caddy/sites/aster.caddy)
   is installed on the loopback listener. The tunnel preserves the public
   hostname through Caddy on port 8080 to Aster on port 8500.
2. Fill [aster.env.example](aster.env.example) outside the checkout at
   `~/.config/secrets/aster.env` with mode `0600`. All four fields are
   required. Keep the callback at `https://aster.chan179.com/auth/callback`.
   The runtime credentials stay on the VPS.
3. Restrict the GitHub `production` environment to `main`. Configure
   `TS_CLIENT_ID`, `TS_AUDIENCE`, `VPS_TS_IP`, `VPS_HOST_KEY` and
   `ASTER_DEPLOY_KEY` as environment secrets. Use `tag:ci-aster` for
   Tailscale OIDC.

For private images, sign in once as the deployment user with a GitHub
classic token scoped to `read:packages` and access to the Aster package.

```sh
install -d -m 700 "$HOME/.config/containers"
podman login --authfile "$HOME/.config/containers/auth.json" ghcr.io
```

[Actions](../../.github/workflows/aster.yml) requires the npm audit
and mocked SSH checks to pass before building or deploying. Both build jobs use
the [same script](build-image) for mock deployment checks,
unit tests, a production build and VPS runtime tests with disposable SQLite.
Pull requests use read-only permissions and stop after testing. Main pushes
and normal manual runs on main publish `ghcr.io/chandra179/aster:<commit-sha>` and send the SHA over
SSH to Full. To retry the current main revision, choose **Aster image**,
**Run workflow**, then **redeploy**. This reruns the audit and uses the
existing image without rebuilding.

Full verifies the current main SHA and invokes `deploy/compose/install-service`.
The installer checks the image label before switching images. On a fresh
host it initializes SQLite. On updates it takes a backup before startup
applies pending migrations. Failed activation attempts restore the previous
image where available. Database rollback is manual to preserve new writes.

## Operations

Verify the running service and Caddy route from the VPS.

```sh
systemctl --user is-active aster.service aster-backup.timer
curl -fsS http://127.0.0.1:8500/ready
curl -fsS -o /dev/null http://127.0.0.1:8500/reads.json
curl -fsS -o /dev/null http://127.0.0.1:8500/api/news
curl -fsS -H 'Host: aster.chan179.com' http://127.0.0.1:8080/ready
```

The container runs with a 0.5 CPU and 512 MiB limit. SQLite lives in
`~/.local/share/aster`. Daily and pre-deploy snapshots share a 14-snapshot
window in `~/.local/share/aster-backups`. Arrange encrypted off-host copies
separately. Restore with the service stopped, preserving the entire old data
directory including WAL files and placing the verified snapshot alone in
a fresh directory as `aster.db`.

## Local development

Run `make install` with Node 24. `make local` builds the site, applies
migrations to local D1 and starts Wrangler at `http://127.0.0.1:8787`.
Run `make ingest` in another terminal to fetch public feeds. The local
configuration has no hosted route, timer, OAuth credentials or AI binding.

Run `make test`, `sh deploy/compose/test-deploy` and
`python3 -B deploy/test_initialize.py` from the repository root.
With PyYAML 6.0.3 and OpenSSH installed, run
`python3 -B deploy/compose/test-workflow.py` to test SSH retries and key
validation with a temporary key and a simulated host.
For the page smoke test, install Playwright and Chromium locally, then
run `npm run build && REQUIRE_BROWSER=1 npm run test:page`.
