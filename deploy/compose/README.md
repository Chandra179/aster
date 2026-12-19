# Aster on the shared VPS

The current Worker stays live until cutover. The user cron runner already tracks
Chandra179/aster main. The installer exits inactive before the initial import.
Run the first deployment manually after importing, even if cron recorded a successful skip.

## Prepare before pausing writes

Run from ~/work/aster as the rootless deployment user. Store runtime credentials
and temporary migration credentials separately. Keep the existing Google OAuth
client and callback https://aster.chan179.com/auth/callback. Use a Workers AI
token for runtime and a separate account-scoped token for D1 export, D1 read
queries and KV reads. No tunnel or DNS credentials belong in the container.

```sh
install -d -m 700 ~/.config/secrets
for name in aster aster-import; do
  file="$HOME/.config/secrets/$name.env"
  test -e "$file" || install -m 600 "deploy/compose/$name.env.example" "$file"
done
```

Fill both files privately with plain KEY=value lines. Check D1 reads are available
for count verification. Test the import logic and prebuild before downtime.

```sh
python3 -B deploy/test_migrate.py
podman build --cpu-period=100000 --cpu-quota=75000 --memory=1400m --ignorefile deploy/compose/ignore -f deploy/compose/Containerfile -t localhost/aster:latest .
```

## Final copy

Pause all Worker requests and cron triggers, wait for running jobs to finish and
KV updates to propagate, and keep writes paused throughout validation. Do not
remove D1 or KV. Keep a private export off the host for recovery. In a subshell
load the trusted import credentials, then run the installer.

```sh
( set -ea; . "$HOME/.config/secrets/aster-import.env"; python3 deploy/migrate.py --writers-stopped ) &&
deploy/compose/install-service
```

The importer verifies the table inventory, every table count, migration history,
foreign keys, integrity and KV keys. It refuses to replace an existing database.
Revoke the temporary token after verification. Check the signed-in account,
saved articles, subscriptions and news before opening access. If checks fail,
stop aster.service and restore the Worker route and schedules before accepting writes.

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
