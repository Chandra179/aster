import type { StoredItem } from './store.ts';

// /reads.xml is for feed readers, which only need the latest posts.
export const RSS_ITEMS = 50;

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderRss(items: StoredItem[], siteUrl: string, now: Date, channel = { title: 'Reads', description: 'Latest posts from other engineering blogs.' }): string {
  const entries = items
    .map(
      (i) => `<item>
<title>${escapeXml(`${i.source}: ${i.title}`)}</title>
<link>${escapeXml(i.link)}</link>
<guid isPermaLink="true">${escapeXml(i.link)}</guid>
<description>${escapeXml(i.summary)}</description>
<pubDate>${new Date(i.date).toUTCString()}</pubDate>
</item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
<title>${escapeXml(channel.title)}</title>
<link>${escapeXml(siteUrl)}/</link>
<description>${escapeXml(channel.description)}</description>
<lastBuildDate>${now.toUTCString()}</lastBuildDate>
${entries}
</channel>
</rss>
`;
}
