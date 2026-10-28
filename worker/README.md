# Reads Worker

Serves `/reads.xml` and `/reads.json`, and runs a Cron Trigger every 15 minutes that
refreshes one feed per run. Everything else is served from `dist/` as static assets.

## Deploy (Cloudflare free plan)

1. Create the KV namespace and paste its id into `wrangler.jsonc` (`kv_namespaces[0].id`):

   ```sh
   npx wrangler kv namespace create FEEDS
   ```

2. Set `SITE_URL` in `wrangler.jsonc` to your real domain.
3. Build the site, then deploy the Worker:

   ```sh
   npm run build
   npx wrangler deploy -c worker/wrangler.jsonc
   ```

4. Check the first scheduled run in the Cloudflare dashboard (Workers, then this Worker, then Logs),
   or open `/reads.json` after about 15 minutes.

## Local test

```sh
npm run build
npx wrangler dev -c worker/wrangler.jsonc --local
curl "http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*/15+*+*+*+*"
curl http://127.0.0.1:8787/reads.json
```

## Limits to keep in mind

- Free plan: 10 ms of CPU per invocation, so one feed per cron run (`SOURCES_PER_RUN` in `worker/src/ingest.ts`).
- Free plan: 1,000 KV writes per day. One write per run is 96 a day.
