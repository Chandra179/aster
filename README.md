# Aster

A Go service and a React reader for jobs, news, social discussions and books. The local demo runs with bundled examples. It doesn't need OAuth, PostgreSQL, an AI model or external feeds.

## Run the demo

Use Go 1.27.1 or newer and Node 24 with npm. Run these commands at the repository root.

```sh
npm ci --prefix web
make demo
```

Open [Aster](http://127.0.0.1:8080). To use another port, run `LISTEN_ADDR=127.0.0.1:8787 make demo`. Demo mode ignores database settings and keeps guest data under its own browser storage key. Some sample links use example.org.

Try **Find work**, **Go** and **Jakarta**. Open a title for details, save it and change your preferences. Saved snapshots stay in your library. To start with a broad feed, skip onboarding. Search or save related items repeatedly to see an interest suggestion. Accepting it adds the topic.

For frontend iteration run `ASTER_DEMO=1 make api` and `npm --prefix web run dev` in separate terminals. Vite forwards API and OAuth calls to the Go listener on port 8080.

## Verify

```sh
make test
make lint
make build
```

`make verify` runs all three. Tests are colocated Go and TypeScript unit tests. No live databases, credentials, browser automation or provider requests are required.

## PostgreSQL mode

Use a fresh PostgreSQL database. The migration command uses DATABASE_DIRECT_URL, while the API and scheduler use DATABASE_URL. Set these through the process environment and unset ASTER_DEMO. Run `make migrate` from the root, build with `make web`, then run `make api` and `make scheduler` separately. The scheduler fetches live data and may consume provider quotas. Use one scheduler instance. The migrator tracks applied filenames, so add new SQL files for future schema changes.

See [architecture and runtime configuration](docs/architecture.md). See [production deployment](deploy/compose/README.md) for the VPS installer and Infisical scopes. Blend integration is deferred. The previous implementation is in Git history at ee793df. No legacy data is imported.
