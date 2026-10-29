// Picks up to two of our fixed topics for a post. A blog's own tags are only matched against the word lists below,
// never shown, so a new tag can never add a chip. Each match is worth more in the tags than in the title, and more in
// the title than in the summary; a post nothing matches gets the blog's own label.
const RULES: [category: string, words: string[]][] = [
  ['AI and ML', [
    'ai', 'ml', 'machine learning', 'deep learning', 'artificial intelligence', 'llm', 'genai', 'generative', 'gpt',
    'chatgpt', 'openai', 'anthropic', 'claude', 'gemini', 'codex', 'copilot', 'transformer', 'neural', 'nlp',
    'computer vision', 'reinforcement learning', 'embedding', 'vector search', 'fine tuning', 'diffusion', 'rag', 'prompt',
    'agentic', 'agent', 'mcp', 'model training', 'inference', 'pytorch', 'tensorflow', 'jax', 'cuda', 'gpu', 'tpu',
    'hugging face', 'huggingface', 'speech', 'transcription', 'multimodal', 'foundation model', 'language model',
    'alignment', 'recommendation', 'ranking', 'personalization', 'mlops', 'data science',
  ]],
  ['Infrastructure', [
    'kubernetes', 'k8s', 'docker', 'container', 'devops', 'sre', 'cloud', 'aws', 'gcp', 'azure', 'terraform',
    'infrastructure', 'observability', 'monitoring', 'tracing', 'logging', 'networking', 'network', 'cdn', 'dns', 'ddos',
    'proxy', 'load balancing', 'load balancer', 'deployment', 'deploy', 'ci cd', 'ci', 'build system', 'monorepo',
    'reliability', 'outage', 'incident', 'postmortem', 'serverless', 'edge', 'datacenter', 'data center', 'kernel', 'linux',
    'security', 'authentication', 'oauth', 'encryption', 'zero trust', 'platform engineering', 'microservice',
    'service mesh', 'grpc', 'rpc', 'scheduler', 'capacity', 'autoscaling', 'hardware', 'storage', 'latency', 'throughput',
    'distributed',
  ]],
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
    'perl', 'compiler', 'programming language', 'type system', 'type checking', 'garbage collector', 'jvm', 'runtime',
    'interpreter', 'concurrency', 'async', 'generics', 'static analysis', 'linter', 'refactoring', 'sdk', 'dependency',
    'open source', 'syntax', 'memory safety', 'toolchain',
  ]],
  ['Web and Mobile', [
    'web', 'website', 'browser', 'chrome', 'safari', 'frontend', 'front end', 'css', 'html', 'react', 'vue', 'angular',
    'svelte', 'nextjs', 'ios', 'android', 'mobile', 'app', 'swiftui', 'jetpack compose', 'react native', 'flutter', 'pwa',
    'webassembly', 'wasm', 'webgl', 'webgpu', 'accessibility', 'design system', 'ui', 'ux', 'user interface',
    'user experience', 'rendering', 'animation', 'graphics', 'game', 'gaming', 'video', 'bundle', 'bundler', 'webpack',
    'vite', 'seo', 'responsive', 'component', 'checkout', 'web performance',
  ]],
];

const matchers = RULES.map(([category, words]) => ({
  category,
  re: new RegExp(`\\b(?:${words.join('|')})(?:s|es)?\\b`, 'g'),
}));

// Lowercase letters and digits only, so "Machine-Learning" and "machine learning" are the same.
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export const WEIGHTS = { tags: 3, title: 2, summary: 1 };
export const MAX_CATEGORIES = 2;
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
  const scored = matchers
    .map(({ category, re }) => ({
      category,
      score: parts.reduce((sum, [text, weight]) => sum + (text.match(re) ?? []).length * weight, 0),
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
