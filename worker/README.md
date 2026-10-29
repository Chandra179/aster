# Reads Worker

Serves `/reads.xml` and `/reads.json`, and runs a Cron Trigger every 5 minutes that
refreshes the one most overdue feed per run, and keeps an archive of posts (100 per source, 1000 overall, newest first). A feed is cached in KV for 12 hours; one that failed is
retried after 15 minutes. Transient errors (network, timeout, 408, 429, 5xx) are retried inside the run
5 times with exponential backoff (5, 10, 20, 40, 80 s). Everything else is served from `dist/` as static assets.

## Deploy (Cloudflare free plan)

1. Create the KV namespace and paste its id into `wrangler.jsonc` (`kv_namespaces[0].id`):

   ```sh
   npx wrangler kv namespace create FEEDS
   ```

2. Set `SITE_URL` in `wrangler.jsonc` to your real domain.
3. Deploy from Cloudflare (Workers Builds), so nothing needs to run on your machine:
   - In the dashboard open Workers & Pages, then `engineering-blog`, then Settings, then Builds, and connect the GitHub repo and the `main` branch.
   - Build command: `npm ci && npm test && npm run build` (the Worker serves `dist/`, so the site is built first).
   - Deploy command: `npx wrangler deploy -c worker/wrangler.jsonc`. Leave the root directory as the repo root.
   - The Worker name in the dashboard must match `"name": "engineering-blog"` in `wrangler.jsonc`.
   - Every push to `main` then builds and deploys. To deploy by hand instead, run `make deploy`.

   Settings stay in `wrangler.jsonc`: a deploy overwrites the Worker's bindings and variables with the file, so the KV id and `SITE_URL` live in the repo (neither is a secret). Real secrets go in with `npx wrangler secret put NAME`, never in `vars`.
4. Check the first scheduled run in the Cloudflare dashboard (Workers, then this Worker, then Logs),
   or open `/reads.json` after about 5 minutes. All sources are filled after about (sources x 5) minutes.

## Local test

```sh
npm run build
npx wrangler dev -c worker/wrangler.jsonc --local
curl "http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*/5+*+*+*+*"
curl http://127.0.0.1:8787/reads.json
```

## Limits to keep in mind

- Free plan: 10 ms of CPU per invocation, so one feed per cron run (`SOURCES_PER_RUN` in `worker/src/ingest.ts`).
- Runs with nothing due write nothing to KV.
- Free plan: 1,000 KV writes per day. At most one write per run is 288 a day.
