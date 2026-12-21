import config from '../../data/social.json' with { type: 'json' };
import type { CardActivity } from './bluesky.ts';
import type { StoryCard } from '../news/news.ts';

export { config };
export const regions = config.regions.filter((r) => r.enabled);
export const hour = 3600000;
export const trendWindow = config.trending.windowMinutes * 60000;
export const ttl = config.refreshMinutes * 60000;
export const windowMs = config.discoveryWindowHours * hour;
export type Mode = 'All' | 'News' | 'Social';
export interface Topic {
  id: string;
  headline: string;
  vector?: string;
  regions: string[];
  links: string[];
  accounts: number;
  discussions: number;
  latest: number;
  trending: boolean;
  score: number;
}

export function preferences(raw: string | null) {
  let saved: { mode?: Mode; regions?: string[] } = {};
  try { saved = JSON.parse(raw ?? '{}') ?? {}; } catch { /* use defaults */ }
  const mode: Mode = saved.mode === 'News' || saved.mode === 'Social' ? saved.mode : 'All';
  const valid = (ids: string[]) => regions.map((r) => r.id).filter((id) => ids.includes(id));
  const picked = Array.isArray(saved.regions) ? valid(saved.regions) : [];
  const defaults = valid(config.defaultRegions);
  return { mode, regions: picked.length ? picked : defaults.length ? defaults : regions.map((r) => r.id) };
}

export function canonical(link: string) {
  try {
    const url = new URL(link);
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|mc_cid$)/i.test(key)) url.searchParams.delete(key);
    url.searchParams.sort();
    return url.href;
  } catch { return link; }
}

export const tokens = (text: string) => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const aliases = new Map(Object.entries({
  banjir:'flood', flooding:'flood', floods:'flood', gempa:'earthquake', quakes:'earthquake', quake:'earthquake',
  pemilu:'election', elections:'election', kebakaran:'fire', hujan:'rain', badai:'storm', selatan:'south',
  utara:'north', barat:'west', timur:'east', longsor:'landslide', kereta:'train', ekonomi:'economy',
  iklim:'climate', presiden:'president', erupsi:'eruption',
}));
const ignore = new Set('and the for from with this that was were have after over about their are more will news breaking latest today update updates says reported live via yang dan dari oleh untuk ini ada pada dalam atau saat dengan setelah hari berita terkini karena'.split(' '));
export function terms(text: string) {
  return [...new Set(tokens(text).filter((t) => t.length >= 3 && !ignore.has(t)).map((t) => aliases.get(t) ?? t))].slice(0, 24);
}
export function related(a: string[], b: string[], semantic = false) {
  const common = a.filter((t) => b.includes(t)).length;
  if (common < 2) return false;
  const size = Math.min(a.length, b.length);
  return semantic || (common >= 3 && common / size >= 0.45) || (size === 2 && common === 2 && a.length === b.length);
}

export function classify(text: string, langs: string[]) {
  const plain = ' ' + tokens(text).join(' ') + ' ';
  const specific = regions.filter((r) => r.id !== 'global' && (!langs.length || langs.some((l) => r.languages.includes(l))) && r.entities.some((e) => plain.includes(' ' + e.toLowerCase() + ' ')));
  if (specific.length) return specific.map((r) => r.id);
  return regions.filter((r) => r.id === 'global' && (!langs.length || langs.some((l) => r.languages.includes(l)))).map((r) => r.id);
}

export function rank(accounts: number, recent: number, previous: number, distinct: number, age: number, covered: boolean) {
  if (!accounts) return { score: 0, trending: false };
  const w = config.weights;
  const score = w.accounts * Math.min(1, Math.log2(1 + accounts) / 6) +
    w.velocity * (covered ? Math.max(0, (recent - previous) / accounts) : 0) +
    w.freshness * Math.exp(-age / (2 * hour)) + w.diversity * Math.min(1, distinct / accounts);
  return { score, trending: covered && recent >= config.trending.minimumAccounts && recent >= config.trending.growthFactor * previous };
}

export function similar(x: Int8Array, y: Int8Array) {
  return x.length === y.length && x.reduce((sum, v, i) => sum + v * y[i], 0) >= 0.92 * 127 ** 2;
}

export interface Entry { card?: StoryCard; topic?: Topic; newsRank?: number; socialRank?: number }
type Ranking = typeof config.ranking;

export function fusion(entry: Entry, options: Ranking = config.ranking) {
  const { newsWeight, socialWeight, rankConstant: k } = options;
  return (entry.newsRank ? newsWeight / (k + entry.newsRank) : 0) +
    (entry.socialRank ? socialWeight / (k + entry.socialRank) : 0);
}

export function combine(cards: StoryCard[], topics: Topic[], mode: Mode,
  semantic?: (card: StoryCard, topic: Topic) => boolean,
  activity: ReadonlyMap<StoryCard, CardActivity> = new Map(), options: Ranking = config.ranking): Entry[] {
  const news: Entry[] = cards.map((card, i) => ({ card, newsRank: i + 1 }));
  if (mode === 'News') return news;
  const social: Entry[] = [];
  for (const topic of topics) {
    const match = news.find(({ card }) => card!.links.some((link) => topic.links.includes(canonical(link)))) ??
      news.find(({ card }) => related(terms(card!.headline), terms(topic.headline))) ??
      news.find(({ card }) => related(terms(card!.headline), terms(topic.headline), true) && semantic?.(card!, topic));
    if (match?.topic) continue;
    if (match) match.topic = topic;
    social.push(match ?? { topic });
  }
  const { maxStories: count, socialSlots } = options;
  // Card lookups are global. Only independent, region-filtered topics qualify
  // for Discussions. In All, use a card sample when no matched topic exists.
  if (mode === 'All') {
    for (const e of news) if (!e.topic && activity.get(e.card!)?.accounts) social.push(e);
  }
  const signal = (e: Entry) => e.topic ?? activity.get(e.card!)!;
  social.sort((a, b) => Number(signal(b).trending) - Number(signal(a).trending) ||
    (signal(b).score ?? 0) - (signal(a).score ?? 0) || signal(b).accounts - signal(a).accounts);
  social.forEach((e, i) => { e.socialRank = i + 1; });
  if (mode === 'Social') return social.slice(0, count);
  const standalone = social.filter((entry) => !entry.card);
  const n = Math.min(news.length, count - Math.min(socialSlots, standalone.length));
  if (options.algorithm === 'news-first') return [...news.slice(0, n), ...standalone.slice(0, count - n)];
  const result = news.sort((a, b) => fusion(b, options) - fusion(a, options)).slice(0, n);
  // Reserve evenly spaced discovery positions. Otherwise unmatched topics
  // with only one contributing rank would nearly always land at the end.
  const reserved = standalone.slice(0, count - n);
  const size = n + reserved.length;
  reserved.forEach((entry, i) => result.splice(Math.floor(size * (i + 1) / (reserved.length + 1)), 0, entry));
  return result;
}
