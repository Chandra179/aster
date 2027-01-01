import './network.mjs';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { extname } from 'node:path';
import worker from '../worker/src/index.ts';
import { CARD_CRON, NEWS_DISCOVERY_CRON, FEED_REFRESH_CRON } from '../worker/src/schedule.ts';
import { storage } from './storage.mjs';

const origin = 'https://aster.chan179.com';
const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, CLOUDFLARE_ACCOUNT_ID, WORKERS_AI_TOKEN } = process.env;
const enabled = !!WORKERS_AI_TOKEN && /^[a-f0-9]{32}$/.test(CLOUDFLARE_ACCOUNT_ID ?? '');
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
  throw Error('Incomplete Aster runtime configuration');
}
const { db, DB, FEEDS } = storage(process.env.ASTER_DB ?? '/data/aster.db');
const assets = new Set(await readdir('dist', { recursive: true }));
if (!assets.has('index.html')) throw Error('Missing Astro build');
const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml',
  '.png':'image/png', '.ico':'image/x-icon', '.webp':'image/webp', '.woff2':'font/woff2', '.txt':'text/plain', '.json':'application/json' };
const limits = new Map();
const env = {
  DB, FEEDS, SITE_ORIGIN: origin, SITE_URL: origin, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
  NEWS_ENABLED: true,
  ...(enabled ? {
    AI_CLASSIFY: 'on', SUMMARY: 'on', SUMMARY_MODEL: '@cf/meta/llama-3.1-8b-instruct-fast',
    SUMMARY_PER_USER_DAY: '20', SUMMARY_SITE_DAY: '200',
    AI: {
      async run(model, input) {
        const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + CLOUDFLARE_ACCOUNT_ID + '/ai/run/' + model, {
          method: 'POST', headers: { authorization: 'Bearer ' + WORKERS_AI_TOKEN, 'content-type': 'application/json' },
          body: JSON.stringify(input), signal: AbortSignal.timeout(30000), redirect: 'error',
        });
        if (!response.ok) throw Error('AI request failed ' + response.status);
        const body = await response.json();
        if (!body.success) throw Error('AI request rejected');
        return body.result;
      },
    },
  } : {}),
  BLUESKY_LIMIT: {
    async limit({ key }) {
      const count = limits.get(key) ?? 0;
      if (count >= 12 || limits.size >= 10000) return { success: false };
      limits.set(key, count + 1);
      return { success: true };
    },
  },
  ASSETS: {
    async fetch(request) {
      const name = new URL(request.url).pathname.slice(1) || 'index.html';
      const type = types[extname(name)];
      if (!assets.has(name) || !type) return new Response(null, { status: 404 });
      if (!['GET','HEAD'].includes(request.method)) return new Response(null, { status: 405 });
      return new Response(await readFile('dist/' + name), { headers: {
        'content-type': type, 'cache-control': name.startsWith('_astro/') ? 'public,max-age=31536000,immutable' : 'no-cache',
      } });
    },
  },
};

const report = error => console.error(error.name, error.message);
export async function handle(req, res) {
  try {
    if (req.url === '/ready') {
      db.prepare('SELECT 1 FROM users LIMIT 1').get();
      return res.end('ready');
    }
    if (!req.url.startsWith('/') || req.url.startsWith('//')) return res.writeHead(400).end();
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 2097152) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    const request = new Request(origin + req.url, {
      method: req.method, headers: req.headers, body: length ? Buffer.concat(chunks) : undefined,
    });
    const response = await worker.fetch(request, env, { waitUntil: p => p.catch(report) });
    const body = Buffer.from(await response.arrayBuffer());
    for (const [key, value] of response.headers) if (key !== 'set-cookie') res.setHeader(key, value);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) res.setHeader('set-cookie', cookies);
    res.writeHead(response.status).end(body);
  } catch (error) {
    report(error);
    res.writeHead(500).end();
  }
}

const running = new Set();
async function tick() {
  limits.clear();
  const scheduledTime = Date.now();
  const minute = new Date(scheduledTime).getUTCMinutes();
  if (minute === 0) db.exec('DELETE FROM aster_kv WHERE expires<=unixepoch()');
  const jobs = [NEWS_DISCOVERY_CRON, CARD_CRON];
  if ([0, 2].includes(minute % 5)) jobs.push(FEED_REFRESH_CRON);
  for (const cron of jobs) {
    if (running.has(cron)) continue;
    running.add(cron);
    try {
      const tasks = [];
      await worker.scheduled({ cron, scheduledTime }, env, { waitUntil: p => tasks.push(p) });
      await Promise.all(tasks);
    } catch (error) { report(error); }
    finally { running.delete(cron); }
  }
}
if (import.meta.main) {
  const server = createServer(handle).listen(8080);
  const timer = setInterval(() => tick().catch(report), 60000);
  process.on('SIGTERM', () => {
    clearInterval(timer);
    server.close(() => {
      const wait = setInterval(() => {
        if (!running.size) { clearInterval(wait); db.close(); process.exit(0); }
      }, 100);
    });
  });
}
