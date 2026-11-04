import { authEnabled, getSessionUser } from './auth.ts';
import { viaEdge, type Edge } from './edge.ts';
import { json, randomToken, sameOrigin } from './http.ts';
import { READS_KEY, type Env, type Reads } from './ingest.ts';
import { readsFromAggregate } from './reads.ts';
import { newestFirst } from './store.ts';
import type { Source } from '../../src/lib/feeds.ts';
import { DEFAULT_SETTINGS, LANE_POSTS, WORD_POSTS, digestPeriod, lanesOf, parseSettings, pickSpread, type DigestSettings } from '../../src/lib/digest.ts';
import { storedBriefing } from './briefing.ts';
import { FOLLOW_BLOG_PREFIX, FOLLOW_PREFIX, wordFinder } from '../../src/lib/muted-words.ts';

export const DIGEST_PREFIX = '/digest/';
// How long a digest address is kept at the edge. After a reset the old address may still answer for this long.
const DIGEST_MAX_AGE = 300;
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;

interface Row {
  user_id: string;
  token: string;
  cadence: string;
  words: number;
  news: number;
  environment: number;
  invention: number;
  briefing: number;
}

const settingsOf = (r: Row): DigestSettings => ({ cadence: r.cadence === 'weekly' ? 'weekly' : 'daily', words: !!r.words, news: !!r.news, environment: !!r.environment, invention: !!r.invention, briefing: !!r.briefing });

async function followedWords(db: D1Database, userId: string): Promise<string[]> {
  const rows = (await db.prepare("SELECT source FROM muted_sources WHERE user_id = ?1 AND muted = 1 AND source LIKE 'follow:%' ORDER BY source").bind(userId).all<{ source: string }>()).results;
  return rows.map((r) => r.source.slice(FOLLOW_PREFIX.length));
}

async function followedBlogNames(db: D1Database, userId: string): Promise<string[]> {
  const rows = (await db.prepare("SELECT source FROM muted_sources WHERE user_id = ?1 AND muted = 1 AND source LIKE 'fblog:%' ORDER BY source").bind(userId).all<{ source: string }>()).results;
  return rows.map((r) => r.source.slice(FOLLOW_BLOG_PREFIX.length));
}

const addressOf = (env: { SITE_URL: string }, token: string) => `${env.SITE_URL}${DIGEST_PREFIX}${token}.xml`;

// GET /api/digest: the signed-in reader's digest settings, the words it follows, and the private address (null until it is first saved).
// POST /api/digest: { cadence?, words?, news?, environment?, invention?, reset? } saves the settings, makes the address on the first save,
// and makes a new one when `reset` is true (the old address then stops working).
export async function handleDigest(request: Request, env: Env, now: number = Date.now()): Promise<Response> {
  if (!authEnabled(env)) return json({ error: 'Not set up' }, 404);
  const user = await getSessionUser(request, env, now);
  if (!user) return json({ error: 'Sign in first' }, 401);
  const db = env.DB!;
  const row = await db.prepare('SELECT * FROM digests WHERE user_id = ?1').bind(user.id).first<Row>();

  if (request.method === 'POST') {
    if (!sameOrigin(request) || !(request.headers.get('content-type') ?? '').startsWith('application/json')) return json({ error: 'Not allowed' }, 403);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'body must be JSON' }, 400);
    }
    const next = parseSettings(body, row ? settingsOf(row) : DEFAULT_SETTINGS);
    if (!next) return json({ error: 'bad settings' }, 400);
    const reset = (body as { reset?: unknown } | null)?.reset === true;
    if (!row) {
      await db
        .prepare('INSERT INTO digests (user_id, token, cadence, words, news, environment, invention, briefing, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
        .bind(user.id, randomToken(16), next.cadence, +next.words, +next.news, +next.environment, +next.invention, +next.briefing, now)
        .run();
    } else {
      await db
        .prepare('UPDATE digests SET token = ?2, cadence = ?3, words = ?4, news = ?5, environment = ?6, invention = ?7, briefing = ?8, updated_at = ?9 WHERE user_id = ?1')
        .bind(user.id, reset ? randomToken(16) : row.token, next.cadence, +next.words, +next.news, +next.environment, +next.invention, +next.briefing, now)
        .run();
    }
  } else if (request.method !== 'GET') {
    return json({ error: 'Method not allowed' }, 405, { allow: 'GET, POST' });
  }

  const saved = request.method === 'POST' ? await db.prepare('SELECT * FROM digests WHERE user_id = ?1').bind(user.id).first<Row>() : row;
  return json({ settings: saved ? settingsOf(saved) : DEFAULT_SETTINGS, url: saved ? addressOf(env, saved.token) : null, words: await followedWords(db, user.id), blogs: await followedBlogNames(db, user.id) });
}

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface Entry {
  source: string;
  title: string;
  link: string;
  note?: string;
}

const section = (title: string, entries: Entry[]) =>
  entries.length
    ? `<h3>${escapeXml(title)} · ${entries.length} post${entries.length === 1 ? '' : 's'}</h3><ul>${entries
        .map((e) => `<li><a href="${escapeXml(e.link)}">${escapeXml(e.title)}</a><br><small>${escapeXml(e.source)}${e.note ? ` · ${escapeXml(e.note)}` : ''}</small></li>`)
        .join('')}</ul>`
    : '';

const LANE_TITLES = { news: 'News', environment: 'Environment', invention: 'Invention' };

// /digest/<token>.xml: one item for the last whole period, from the same stored posts as the page. Followed words are matched against Tech
// posts (not Research or News blogs), as on the page. A period with nothing in it gives a feed with no item. The edge keeps it for five
// minutes. An unknown address is a 404 that is not stored.
export async function serveDigest(
  request: Request,
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  list: Source[],
  cache?: Edge,
  now = new Date(),
): Promise<Response> {
  const token = new URL(request.url).pathname.slice(DIGEST_PREFIX.length).replace(/\.xml$/, '');
  const notFound = () => new Response('No such digest', { status: 404, headers: { 'cache-control': 'no-store' } });
  if (!TOKEN.test(token) || !authEnabled(env)) return notFound();
  const res = await viaEdge(request, ctx, cache, async () => {
    const db = env.DB!;
    const row = await db.prepare('SELECT * FROM digests WHERE token = ?1').bind(token).first<Row>();
    if (!row) return notFound();
    const settings = settingsOf(row);
    const period = digestPeriod(settings.cadence, now.getTime());
    const sections: string[] = [];

    if (settings.words) {
      const find = wordFinder(await followedWords(db, row.user_id));
      const blogs = new Set(await followedBlogNames(db, row.user_id));
      const text = (await env.FEEDS.get(READS_KEY)) ?? (await readsFromAggregate(env, list));
      if (text) {
        const tech = new Set(list.filter((s) => s.kind !== 'Research' && s.kind !== 'News').map((s) => s.name));
        const hits: Entry[] = [];
        for (const i of (JSON.parse(text) as Reads).items.filter((p) => tech.has(p.source)).sort(newestFirst)) {
          const t = Date.parse(i.date);
          if (!(t >= period.start && t < period.end)) continue;
          const word = find(i);
          if (word) hits.push({ source: i.source, title: i.title, link: i.link, note: `matched “${word}”` });
          else if (blogs.has(i.source)) hits.push({ source: i.source, title: i.title, link: i.link, note: 'a blog you follow' });
          if (hits.length >= WORD_POSTS) break;
        }
        sections.push(section('Following', hits));
      }
    }
    for (const lane of lanesOf(settings)) {
      const rows = (
        await db
          .prepare('SELECT outlet AS source, title, link FROM news_posts WHERE lane = ?1 AND date >= ?2 AND date < ?3 ORDER BY date DESC LIMIT 60')
          .bind(lane, new Date(period.start).toISOString(), new Date(period.end).toISOString())
          .all<Entry>()
      ).results;
      sections.push(section(LANE_TITLES[lane], pickSpread(rows, LANE_POSTS)));
    }

    if (settings.briefing && settings.cadence === 'weekly') {
      const themes = await storedBriefing(db, period.key, env);
      if (themes) {
        sections.push(
          `<h3>Research briefing</h3>${themes
            .map((t) => `<p><b>${escapeXml(t.name)}</b><br>${escapeXml(t.text)}</p><ul>${t.posts.map((p) => `<li><a href="${escapeXml(p.link)}">${escapeXml(p.title)}</a> <small>${escapeXml(p.source)}</small></li>`).join('')}</ul>`)
            .join('')}<p><small>Written by an AI model from the titles and descriptions of the week's research posts.</small></p>`,
        );
      }
    }

    const body = sections.filter(Boolean).join('');
    const siteUrl = escapeXml(env.SITE_URL);
    const item = body
      ? `<item>
<title>${escapeXml(`Aster digest · ${period.label}`)}</title>
<link>${siteUrl}/</link>
<guid isPermaLink="false">aster-digest-${period.key}</guid>
<description>${escapeXml(body)}</description>
<pubDate>${new Date(period.end).toUTCString()}</pubDate>
</item>
`
      : '';
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
<title>Aster digest</title>
<link>${siteUrl}/</link>
<description>${settings.cadence === 'weekly' ? 'A weekly digest' : 'A daily digest'} of the words you follow on Aster.</description>
<lastBuildDate>${now.toUTCString()}</lastBuildDate>
${item}</channel>
</rss>
`;
    return new Response(xml, { headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': `public, max-age=${DIGEST_MAX_AGE}`, 'x-robots-tag': 'noindex' } });
  });
  return res ?? notFound();
}
