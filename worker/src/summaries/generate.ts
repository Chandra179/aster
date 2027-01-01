import type { AuthEnv } from '../account/auth.ts';
import { giveBackBoth, limitOf, utcDay } from '../platform/usage.ts';

export const MAX_LINK_LENGTH = 2048;
export const MAX_BODY_BYTES = 8 * 1024;
// 70 words is about 420 characters, and 3 of them need about 320 tokens.
const MAX_BULLET_CHARS = 450;
const MAX_REPLY_TOKENS = 400;
// Sampling for Workers AI's llama-3.1-8b-instruct-fast (its default temperature is 0.6, which is loose for a summary). A low
// temperature and top_p keep the model on the text. The repetition penalty is mild because a summary has to reuse
// the article's own names ("GKE", "Agent Compute Engine"); a strong one pushes the model to paraphrase them away.
const SAMPLING = { temperature: 0.2, top_p: 0.9, repetition_penalty: 1.1 };
const PER_USER_DAY = 10;
const SITE_DAY = 300;
export const DEFAULT_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';

export interface SummaryEnv extends AuthEnv {
  AI?: Ai;
  // Where the stored posts are (the same namespace the ingest writes), to look a post's title and description up.
  FEEDS?: KVNamespace;
  // "on" opens POST /api/summary.
  SUMMARY?: string;
  SUMMARY_MODEL?: string;
  SUMMARY_PER_USER_DAY?: string;
  SUMMARY_SITE_DAY?: string;
}

export type AskSummary = (env: SummaryEnv, model: string, messages: { role: 'system' | 'user'; content: string }[]) => Promise<string>;

export const askSummary: AskSummary = async (env, model, messages) => {
  const out = (await env.AI!.run(model as keyof AiModels, { messages, max_tokens: MAX_REPLY_TOKENS, ...SAMPLING } as never)) as { response?: string };
  return out.response ?? '';
};

export async function summaryAllowance(db: D1Database, env: SummaryEnv, userId: string, now: number) {
  const day = utcDay(now);
  const limits = { user: limitOf(env.SUMMARY_PER_USER_DAY, PER_USER_DAY), site: limitOf(env.SUMMARY_SITE_DAY, SITE_DAY) };
  const used = await db
    .prepare("SELECT user_id, n FROM summary_usage WHERE day = ? AND user_id IN (?, '*')")
    .bind(day, userId)
    .all<{ user_id: string; n: number }>();
  const count = (id: string) => used.results.find((r) => r.user_id === id)?.n ?? 0;
  const refused = count('*') >= limits.site ? 'site-limit' : count(userId) >= limits.user ? 'limit' : null;
  return { day, limits, refused };
}

// Only a model call that throws refunds the charge. Other responses used model time.
export async function askWithRefund(db: D1Database, day: string, userId: string, ask: () => Promise<string>): Promise<string> {
  try {
    return await ask();
  } catch (err) {
    await giveBackBoth(db, 'summary_usage', day, userId).catch(() => undefined);
    throw err;
  }
}

// A short line with no full stop is a label ("Article Summary", "Key points"), not a bullet. A line that repeats the prompt's
// own wording means the model copied its instructions. That is judged against the prompt itself, not a list of phrases that
// would have to be kept in step with it: a line is a copy if it has a run of ECHO_RUN words, in order, that the prompt has.
const SENTENCE_END = /[.!?…]["')\]]*$/;
const MIN_BULLET_WORDS = 4;
const ECHO_RUN = 7;
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const runsOf = (words: string[]) => Array.from({ length: Math.max(0, words.length - ECHO_RUN + 1) }, (_, i) => words.slice(i, i + ECHO_RUN).join(' '));
// The runs of words a prompt has; the story summary (story-summary.ts) has a prompt of its own.
export const promptRuns = (prompt: string): Set<string> => new Set(runsOf(wordsOf(prompt)));
export const echoesPrompt = (line: string, runs: ReadonlySet<string>): boolean => runsOf(wordsOf(line)).some((run) => runs.has(run));

// Turns the model's reply into 2 or 3 plain-text bullets. Fewer than 2 means the reply was not a summary.
export function parseBullets(reply: string, runs: ReadonlySet<string>): string[] {
  const bullets = reply
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^(?:[-*•–]|\d+[.)])\s+/, '')
        .replace(/[*_`#]+/g, '')
        .replace(/^bullet\s*\d+\s*[:.)-]\s*/i, '')
        .trim(),
    )
    .filter((line) => line.length >= 10 && !line.endsWith(':') && !echoesPrompt(line, runs))
    .filter((line) => SENTENCE_END.test(line) || line.split(/\s+/).length >= MIN_BULLET_WORDS)
    .map((line) => (line.length > MAX_BULLET_CHARS ? `${line.slice(0, MAX_BULLET_CHARS - 1).trimEnd()}…` : line))
    .slice(0, 3);
  return bullets.length >= 2 ? bullets : [];
}
