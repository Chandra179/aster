import { readFileSync } from 'node:fs';

const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = JSON.parse(readFileSync(0, 'utf8'));
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) throw Error('Missing OAuth credentials');
Object.assign(process.env, { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET });
