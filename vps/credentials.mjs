import { readFileSync } from 'node:fs';

const settings = JSON.parse(readFileSync(0, 'utf8'));
const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = settings;
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) throw Error('Missing OAuth credentials');
Object.assign(process.env, { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET });
for (const key of ['CLOUDFLARE_ACCOUNT_ID', 'WORKERS_AI_TOKEN']) {
  if (settings[key]) process.env[key] = settings[key];
}
