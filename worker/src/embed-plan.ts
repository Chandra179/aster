import { AI_BATCH, estimateTokens, postText } from './ai-classify.ts';

// Which posts an embedding run should send to the model, shared by the News cron (news.ts, state in D1) and the vectors cron
// (vectors.ts, state in KV). Two things have to hold on the free plan:
//
// 1. A day's spending has a ceiling. The topic stage has its own (DAILY_TOKEN_CAP, 3 M estimated tokens, kept in the KV
//    state that ingest writes). These two jobs keep theirs apart from it, in the store each already writes to, so a run
//    that finds the ceiling reached simply does nothing. A normal day is far below: about 100 tokens a post, so ~100,000
//    for News, and even a first fill or a model change (every post of the window again) is about 200,000.
// 2. One post the model cannot take must not hold up the rest. A batch that fails is marked, and its posts are left alone
//    for EMBED_RETRY_MS; after that they are tried one at a time, so the bad post fails alone and the others get their vector.
export const NEWS_DAILY_TOKEN_CAP = 400_000;
export const VECTORS_DAILY_TOKEN_CAP = 400_000;
export const EMBED_RETRY_MS = 15 * 60 * 1000;

export interface TokenUse {
  day: string;
  tokens: number;
}

// What is left of today's ceiling, given the last recorded use (which may be from an earlier day).
export const tokensLeft = (use: TokenUse | undefined, day: string, cap: number): number => Math.max(0, cap - (use?.day === day ? use.tokens : 0));

export interface Plan<T> {
  // Posts never tried (or not since they last succeeded): one batch call, newest first.
  fresh: T[];
  // A post that failed before and has waited long enough: its own call, so it cannot take other posts down with it.
  retry: T | null;
}

// `missing` lists the posts without a vector, newest first. `failedAt` is the ISO time a post last failed to embed, if it
// did. Together `fresh` and `retry` stay within `left` estimated tokens.
export function planEmbedding<T extends { title: string; summary: string }>(
  missing: T[],
  failedAt: (post: T) => string | undefined,
  now: number,
  left: number,
): Plan<T> {
  const cost = (post: T) => estimateTokens([postText(post)]);
  const fresh: T[] = [];
  let spent = 0;
  for (const post of missing) {
    if (fresh.length >= AI_BATCH) break;
    if (failedAt(post)) continue;
    if (spent + cost(post) > left) break;
    fresh.push(post);
    spent += cost(post);
  }
  const retryBefore = new Date(now - EMBED_RETRY_MS).toISOString();
  let retry: T | null = null;
  for (const post of missing) {
    const at = failedAt(post);
    if (at && at <= retryBefore && (!retry || at < failedAt(retry)!)) retry = post;
  }
  if (retry && spent + cost(retry) > left) retry = null;
  return { fresh, retry };
}
