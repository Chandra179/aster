import { Parser } from 'htmlparser2';
import { hostAllowed } from '../../../src/lib/sources/summary-hosts.ts';

const MAX_PAGE_BYTES = 1024 * 1024;
const MAX_TEXT_CHARS = 12000;
// A long article keeps its start and its end: the conclusion or result is often past a plain cut.
const HEAD_CHARS = 10000;
const MIN_TEXT_CHARS = 200;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 8000;
const USER_AGENT = 'engineering-blog-aggregator/1.0 (+https://aster.chan179.com)';

export class Unreadable extends Error {}

// Reads at most MAX_PAGE_BYTES of a response body.
export async function readLimited(res: Response): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_PAGE_BYTES) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => undefined);
  return new Uint8Array(await new Blob(chunks as BlobPart[]).arrayBuffer()).subarray(0, MAX_PAGE_BYTES);
}

const FURNITURE = new Set(['footer', 'nav', 'aside', 'header', 'form', 'script', 'style', 'noscript', 'button']);
const BLOCKS = new Set(['p', 'li', 'h2', 'h3', 'h4']);
// Short lines of site furniture. A longer paragraph that only mentions one of these words is real text.
const BOILERPLATE = /cookie|subscribe|newsletter|all rights reserved|privacy policy|terms of (?:use|service)|sign up|follow us|skip to (?:main )?content/i;
const MIN_PARAGRAPH_CHARS = 40;
const MIN_HEADING_CHARS = 4;
// A list item that is mostly link text is navigation or "related posts", not article text.
const LINK_HEAVY = 0.6;
const BOILERPLATE_MAX_CHARS = 250;
const GOOD_TEXT_CHARS = 500;

interface Paragraph {
  text: string;
  inMain: boolean;
  skipped: boolean;
  heading: boolean;
  item: boolean;
  linkChars: number;
}

// The text of one tier of paragraphs, without lines that are site furniture.
function joinParagraphs(paragraphs: Paragraph[]): string {
  const kept = paragraphs.filter((p) => {
    if (p.heading) return p.text.length >= MIN_HEADING_CHARS && !BOILERPLATE.test(p.text);
    if (p.item && p.linkChars > p.text.length * LINK_HEAVY) return false;
    return p.text.length >= MIN_PARAGRAPH_CHARS && !/arxivlabs/i.test(p.text) && !(p.text.length <= BOILERPLATE_MAX_CHARS && BOILERPLATE.test(p.text));
  });
  return kept.map((p) => (p.heading ? `\n## ${p.text}\n` : p.text)).join(' ');
}

// Use the same streaming parser on Node and in local Wrangler. Retain only
// the open elements and paragraph text, never a DOM for the downloaded page.
export async function extractText(bytes: Uint8Array): Promise<string> {
  const paragraphs: Paragraph[] = [];
  const stack = [{ main: false, skip: false, link: false, block: false }];
  let current: Paragraph | null = null;
  const flush = () => {
    if (current) {
      current.text = current.text.replace(/\s+/g, ' ').replace(/^Abstract:\s*/i, '').trim();
      if (current.text) paragraphs.push(current);
    }
    current = null;
  };
  new Parser({
    onopentag(tag, attrs) {
      if (stack.length > 512) throw new Unreadable('article nesting limit');
      const parent = stack[stack.length - 1]!;
      const classes = attrs.class ?? '';
      const id = attrs.id ?? '';
      const abstract = tag === 'blockquote' && /(?:^|\s)abstract(?:\s|$)/.test(classes);
      const main = parent.main || abstract || tag === 'main' || tag === 'article' ||
        attrs.itemprop === 'articleBody' || /(?:^|\s)(?:post-content|entry-content|post-body)(?:\s|$)/.test(classes);
      const skip = parent.skip || FURNITURE.has(tag) || /cookie|consent|sidebar/i.test(id) ||
        id === 'comments' || id === 'respond' || /cookie|consent|newsletter|subscribe|sidebar|banner/i.test(classes) ||
        /(?:^|\s)comments(?:\s|$)/.test(classes);
      const block = abstract || BLOCKS.has(tag);
      stack.push({ main, skip, link: parent.link || tag === 'a', block });
      if (block) {
        flush();
        current = { text: '', inMain: main, skipped: skip, heading: tag.startsWith('h'), item: tag === 'li', linkChars: 0 };
      } else if (current && tag === 'br') current.text += ' ';
    },
    ontext(text) {
      const part = stack[stack.length - 1]!;
      if (!current || (part.skip && !current.skipped)) return;
      current.text += text;
      if (part.link) current.linkChars += text.length;
    },
    onclosetag() {
      if (stack.pop()?.block) flush();
    },
  }).end(new TextDecoder().decode(bytes.subarray(0, MAX_PAGE_BYTES)));
  flush();

  const tiers = [
    paragraphs.filter((p) => p.inMain && !p.skipped),
    paragraphs.filter((p) => !p.skipped),
    paragraphs,
  ].map(joinParagraphs);
  // Text from furniture only counts when there is plenty of it: a page whose only paragraphs are in a footer is no article.
  const [inMain, notFurniture, everything] = tiers as [string, string, string];
  const pick =
    [inMain, notFurniture].find((t) => t.length >= GOOD_TEXT_CHARS) ??
    [inMain, notFurniture].find((t) => t.length >= MIN_TEXT_CHARS) ??
    (everything.length >= GOOD_TEXT_CHARS ? everything : undefined);
  if (!pick) {
    const most = Math.max(...tiers.map((t) => t.length));
    const cut = bytes.length >= MAX_PAGE_BYTES ? ' (page cut at the size limit)' : '';
    throw new Unreadable(`only ${most} characters of article text in ${bytes.length} bytes${cut}`);
  }
  return sample(pick);
}

// Keeps the start and the end of a long text, with a marker where the middle was left out.
export function sample(text: string): string {
  if (text.length <= MAX_TEXT_CHARS) return text;
  const tail = MAX_TEXT_CHARS - HEAD_CHARS;
  return `${text.slice(0, HEAD_CHARS).trimEnd()} [...] ${text.slice(-tail).trimStart()}`;
}

export async function fetchPageText(link: string, hosts: string[], fetcher: typeof fetch = fetch): Promise<string> {
  let url = link;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!hostAllowed(url, hosts)) throw new Unreadable('address not allowed');
    const res = await fetcher(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'user-agent': USER_AGENT, accept: 'text/html' },
    });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      if (!next) throw new Unreadable('redirect without a location');
      url = new URL(next, url).toString();
      continue;
    }
    if (!res.ok) throw new Unreadable(`the site answered HTTP ${res.status}`);
    return extractText(await readLimited(res));
  }
  throw new Unreadable('too many redirects');
}
