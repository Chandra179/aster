// Picks up to two of our fixed topics for a post. A blog's own tags are only matched against the word lists below,
// never shown, so a new tag can never add a chip. Each match is worth more in the tags than in the title, and more in
// the title than in the summary; a post nothing matches gets the blog's own label.
// A third entry lists "strong" words: a hit in the tags or title is unmistakable on its own ("Gemini 3.7 Flash"), so it
// counts as a clear match instead of a weak one. Strong words need not be repeated in the main list.
const RULES: [category: string, words: string[], strong?: string[]][] = [
  ['AI and ML', [
    'ai', 'ml', 'machine learning', 'deep learning', 'artificial intelligence', 'llm', 'genai', 'generative', 'gpt',
    'chatgpt', 'openai', 'anthropic', 'claude', 'gemini', 'codex', 'copilot', 'transformer', 'neural', 'nlp',
    'computer vision', 'reinforcement learning', 'embedding', 'vector search', 'fine tuning', 'diffusion', 'rag', 'prompt',
    'agentic', 'agent', 'mcp', 'model training', 'inference', 'pytorch', 'tensorflow', 'jax', 'cuda', 'gpu', 'tpu',
    'hugging face', 'huggingface', 'speech', 'transcription', 'multimodal', 'foundation model', 'language model',
    'alignment', 'misalignment', 'recommendation', 'ranking', 'personalization', 'mlops', 'data science', 'robotics',
    'robot', 'world model', 'nemotron', 'trainium', 'mistral', 'asr', 'tts',
  ], ['gemini', 'claude', 'gpt', 'chatgpt', 'llm', 'genai', 'pytorch', 'tensorflow', 'frontier model', 'language model', 'foundation model']],
  ['Infrastructure', [
    'kubernetes', 'k8s', 'docker', 'container', 'devops', 'sre', 'cloud', 'aws', 'gcp', 'azure', 'terraform',
    'infrastructure', 'observability', 'monitoring', 'tracing', 'logging', 'networking', 'network', 'cdn', 'dns',
    'proxy', 'load balancing', 'load balancer', 'deployment', 'deploy', 'ci cd', 'ci', 'build system', 'monorepo',
    'reliability', 'outage', 'incident', 'postmortem', 'serverless', 'edge', 'datacenter', 'data center', 'kernel', 'linux',
    'platform engineering', 'microservice',
    'service mesh', 'grpc', 'rpc', 'scheduler', 'capacity', 'autoscaling', 'hardware', 'storage', 'latency', 'throughput',
    'distributed',
  ]],
  ['Security', [
    'security', 'secure', 'vulnerability', 'vulnerabilities', 'cve', 'exploit', 'malware', 'ransomware', 'phishing', 'spam',
    'encryption', 'encrypted', 'cryptography', 'cryptographic', 'post quantum', 'quantum', 'privacy', 'authentication',
    'oauth', 'passkey', 'zero trust', 'ddos', 'attack', 'threat', 'breach', 'secret', 'e2ee', 'end to end', 'safeguard',
    'abuse', 'fraud', 'scam', 'tls', 'certificate', 'cyber', 'cybersecurity', 'defense', 'red teaming', 'bug bounty', 'ctf',
    'sandbox', 'access token', 'censorship', 'circumvention',
  ], ['vulnerability', 'vulnerabilities', 'cve', 'exploit', 'malware', 'ransomware', 'phishing', 'encryption', 'cryptography',
    'cryptographic', 'ddos', 'zero trust', 'cybersecurity', 'cyber', 'bug bounty', 'passkey']],
  ['Data', [
    'data', 'database', 'db', 'sql', 'postgres', 'postgresql', 'mysql', 'nosql', 'mongodb', 'dynamodb', 'analytics',
    'data engineering', 'data pipeline', 'pipeline', 'warehouse', 'lakehouse', 'data lake', 'spark', 'kafka', 'flink',
    'etl', 'elasticsearch', 'search', 'redis', 'cassandra', 'bigquery', 'snowflake', 'dbt', 'airflow', 'iceberg', 'parquet',
    'metrics', 'experimentation', 'a b testing', 'dataset', 'query', 'schema', 'cache', 'caching', 'time series',
    'big data', 'data quality', 'data governance',
  ]],
  ['Languages', [
    'golang', 'rust', 'python', 'java', 'kotlin', 'swift', 'typescript', 'javascript', 'node', 'nodejs', 'deno', 'bun',
    'cpp', 'c', 'csharp', 'dotnet', 'scala', 'ruby', 'rails', 'php', 'elixir', 'erlang', 'haskell', 'ocaml', 'zig', 'lua',
    'perl', 'jvm', 'go 1', 'gopls', 'mojo', 'toolchain',
  ], ['golang', 'gopls', 'rust', 'python', 'typescript', 'kotlin', 'javascript']],
  ['Web and Mobile', [
    'web', 'website', 'browser', 'chrome', 'safari', 'frontend', 'front end', 'css', 'html', 'react', 'vue', 'angular',
    'svelte', 'nextjs', 'ios', 'android', 'mobile', 'app', 'swiftui', 'jetpack compose', 'react native', 'flutter', 'pwa',
    'webassembly', 'wasm', 'webgl', 'webgpu', 'accessibility', 'design system', 'ui', 'ux', 'user interface',
    'user experience', 'rendering', 'animation', 'graphics', 'game', 'gaming', 'video', 'bundle', 'bundler', 'webpack',
    'vite', 'seo', 'changelog', 'patch notes', 'responsive', 'component', 'checkout', 'web performance',
  ]],
  ['Product and Business', [
    'pricing', 'billing', 'revenue', 'partnership', 'partner', 'acquiring', 'acquisition', 'acquires', 'funding', 'ceo',
    'president', 'payments', 'payment', 'stablecoin', 'fintech', 'merchant', 'enterprise', 'economy', 'economic',
    'economics', 'survey', 'birthday', 'sponsor', 'advertiser', 'regulation', 'donate', 'founder', 'hiring', 'employment',
    'workforce', 'monetization', 'subscription', 'nitro', 'org chart', 'career', 'careers', 'office hours', 'halloween', 'offices',
  ], ['pricing', 'billing', 'revenue', 'acquiring', 'acquisition', 'acquires', 'funding', 'stablecoin']],
];

// Second level, only under a topic that is broad enough to need it. A sub-topic is looked for only in a post that already
// has the parent, and is stored in the same list as "Parent: Name", so filters and search treat it like any topic. Kept
// apart from RULES on purpose: the AI stage builds one centre per RULES entry, and sub-topics inside one parent overlap
// too much for that (its agreement check could then switch the stage off for every topic).
const SUBRULES: Record<string, [label: string, words: string[], strong?: string[]][]> = {
  'AI and ML': [
    ['Language and Agents', [
      'llm', 'language model', 'agent', 'agentic', 'chatbot', 'chatgpt', 'gpt', 'claude', 'gemini', 'prompt', 'prompting',
      'rag', 'retrieval', 'reasoning', 'mcp', 'tool use', 'coding assistant', 'code generation', 'nlp', 'translation',
      'speech', 'tokenizer', 'context window', 'fine tuning', 'instruction tuning', 'codex', 'copilot',
    ], ['llm', 'language model', 'agentic', 'chatgpt', 'gpt', 'claude', 'gemini']],
    ['Vision and Robotics', [
      'computer vision', 'image', 'vision', 'video generation', 'diffusion', 'segmentation', 'object detection', 'robot',
      'robotics', 'robotic', 'manipulation', 'autonomous driving', 'self driving', 'point cloud', 'multimodal', 'visual',
    ], ['computer vision', 'robotics', 'diffusion', 'self driving']],
    ['Safety and Alignment', [
      'safety', 'alignment', 'misalignment', 'red teaming', 'jailbreak', 'interpretability', 'bias', 'fairness',
      'responsible', 'oversight', 'guardrail', 'hallucination', 'ethics', 'misuse',
    ], ['alignment', 'red teaming', 'jailbreak', 'interpretability', 'misalignment']],
    ['ML Systems', [
      'training', 'inference', 'serving', 'gpu', 'tpu', 'cuda', 'kernel', 'quantization', 'distillation', 'mlops',
      'distributed training', 'checkpoint', 'accelerator', 'compiler', 'mojo', 'batching', 'kv cache', 'trainium',
    ], ['gpu', 'tpu', 'cuda', 'mlops', 'quantization', 'inference', 'accelerator']],
    ['Applied ML', [
      'recommendation', 'recommender', 'ranking', 'personalization', 'forecasting', 'fraud detection', 'click through',
      'prediction', 'demand', 'eta', 'matching', 'classification', 'embedding',
    ], ['recommendation', 'recommender', 'personalization', 'forecasting']],
  ],
};

export const SUB_SEP = ': ';
// A sub-topic needs at least this score (one title or tag word), so a single mention in the summary adds nothing.
export const SUB_MIN_SCORE = 2;

const wordRe = (words: string[]) => new RegExp(`\\b(?:${words.join('|')})(?:s|es)?\\b`, 'g');
const matchers = RULES.map(([category, words, strong = []]) => ({
  category,
  re: wordRe([...words, ...strong]),
  strongRe: strong.length ? wordRe(strong) : null,
}));

// Lowercase letters and digits only, so "Machine-Learning" and "machine learning" are the same.
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export const WEIGHTS = { tags: 3, title: 2, summary: 1 };
export const MAX_CATEGORIES = 2;
// Added once per strong word found in the tags or title, so a single one is enough for a clear match.
export const STRONG_BONUS = 2;
// Longest part of the summary that is read, so a long description stays cheap to scan.
const SUMMARY_CHARS = 600;

export interface PostText {
  tags: string[];
  title: string;
  summary?: string;
}

// A post whose best topic scores below this is "weak": it keeps the rules' answer but may be re-checked by the AI stage.
export const LOW_SCORE = 3;

export type CategoryBy = 'rules' | 'weak' | 'label' | 'ai';

export interface Categorized {
  categories: string[];
  // rules: a clear match; weak: matched but below LOW_SCORE; label: nothing matched, so the blog's label (or nothing).
  by: Exclude<CategoryBy, 'ai'>;
}

// The post's topics: the best-scoring one, plus the runner-up when it scores at least half as well. A tie goes to
// the topic listed first. Falls back to the blog's own label (or nothing) when no word matches.
export function categorize(post: PostText, fallback?: string): Categorized {
  const parts: [string, number][] = [
    [post.tags.map(normalize).join(' '), WEIGHTS.tags],
    [normalize(post.title), WEIGHTS.title],
    [normalize((post.summary ?? '').slice(0, SUMMARY_CHARS)), WEIGHTS.summary],
  ];
  const headline = `${parts[0][0]} ${parts[1][0]}`;
  const scored = matchers
    .map(({ category, re, strongRe }) => ({
      category,
      score:
        parts.reduce((sum, [text, weight]) => sum + (text.match(re) ?? []).length * weight, 0) +
        (strongRe ? (headline.match(strongRe) ?? []).length * STRONG_BONUS : 0),
    }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { categories: fallback ? [fallback] : [], by: 'label' };
  return {
    categories: scored.filter((c) => c.score * 2 >= scored[0].score).slice(0, MAX_CATEGORIES).map((c) => c.category),
    by: scored[0].score >= LOW_SCORE ? 'rules' : 'weak',
  };
}

// The topic names, for the AI stage, which may only pick from these.
export const TOPICS = RULES.map(([category]) => category);

const subMatchers = Object.entries(SUBRULES).map(([parent, subs]) => ({
  parent,
  subs: subs.map(([label, words, strong = []]) => ({
    name: `${parent}${SUB_SEP}${label}`,
    re: wordRe([...words, ...strong]),
    strongRe: strong.length ? wordRe(strong) : null,
  })),
}));

export const SUBTOPICS = subMatchers.flatMap((m) => m.subs.map((s) => s.name));

// The parent of a sub-topic ("AI and ML: ML Systems" -> "AI and ML"), or null for a top-level topic.
export const parentOf = (name: string): string | null => (name.includes(SUB_SEP) ? name.split(SUB_SEP)[0] : null);

// Only the top-level topics of a list that may also hold sub-topics.
export const topLevel = (categories: string[] | undefined): string[] => (categories ?? []).filter((c) => !c.includes(SUB_SEP));

// The post's top-level topics followed by up to two sub-topics of the parents among them (scored like topics, with the
// same weights and runner-up rule). Anything already a sub-topic in the list is dropped first, so it can be re-run.
export function withSubtopics(categories: string[], post: PostText): string[] {
  const tops = topLevel(categories);
  const parts: [string, number][] = [
    [post.tags.map(normalize).join(' '), WEIGHTS.tags],
    [normalize(post.title), WEIGHTS.title],
    [normalize((post.summary ?? '').slice(0, SUMMARY_CHARS)), WEIGHTS.summary],
  ];
  const headline = `${parts[0][0]} ${parts[1][0]}`;
  const found = subMatchers
    .filter((m) => tops.includes(m.parent))
    .flatMap((m) => m.subs.map((s) => ({
      name: s.name,
      score: parts.reduce((sum, [text, weight]) => sum + (text.match(s.re) ?? []).length * weight, 0) + (s.strongRe ? (headline.match(s.strongRe) ?? []).length * STRONG_BONUS : 0),
    })))
    .filter((s) => s.score >= SUB_MIN_SCORE)
    .sort((a, b) => b.score - a.score);
  return [...tops, ...found.filter((s) => s.score * 2 >= found[0].score).slice(0, 2).map((s) => s.name)];
}
