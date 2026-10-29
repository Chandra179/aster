// Picks one of our fixed topics for a post. A blog's own tags are only matched against the word lists below,
// never shown, so a new tag can never add a chip. Order: the post's tags, then its title, then the blog's own label.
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

// The topic with the most word matches in the text; the first listed wins a tie; undefined when nothing matches.
function best(text: string): string | undefined {
  let top: string | undefined;
  let topScore = 0;
  for (const { category, re } of matchers) {
    const score = (text.match(re) ?? []).length;
    if (score > topScore) {
      top = category;
      topScore = score;
    }
  }
  return top;
}

export function categorize(tags: string[], title: string, fallback?: string): string | undefined {
  return best(tags.map(normalize).join(' ')) ?? best(normalize(title)) ?? fallback;
}
