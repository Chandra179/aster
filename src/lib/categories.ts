// Picks one of our fixed topics for a post. A blog's own tags are only matched against the word lists below,
// never shown, so a new tag can never add a chip. Order: the post's tags, then its title, then the blog's own label.
const RULES: [category: string, words: string[]][] = [
  ['AI and ML', [
    'ai', 'ml', 'machine learning', 'deep learning', 'artificial intelligence', 'llm', 'genai', 'generative', 'gpt', 'chatgpt',
    'openai', 'anthropic', 'claude', 'gemini', 'codex', 'transformer', 'neural', 'nlp', 'computer vision', 'reinforcement learning',
    'embedding', 'fine tuning', 'diffusion', 'rag', 'prompt', 'agentic',
  ]],
  ['Infrastructure', [
    'kubernetes', 'k8s', 'docker', 'container', 'devops', 'sre', 'cloud', 'aws', 'gcp', 'azure', 'terraform', 'infrastructure',
    'observability', 'monitoring', 'networking', 'network', 'cdn', 'ddos', 'load balancing', 'deployment', 'ci cd', 'reliability',
    'outage', 'incident', 'serverless', 'datacenter', 'data center', 'kernel', 'linux', 'security', 'platform engineering',
  ]],
  ['Data', [
    'data', 'database', 'sql', 'postgres', 'postgresql', 'mysql', 'nosql', 'analytics', 'data engineering', 'data pipeline',
    'warehouse', 'lakehouse', 'spark', 'kafka', 'flink', 'etl', 'elasticsearch', 'redis', 'cassandra', 'bigquery', 'snowflake',
    'dbt', 'data science', 'metrics', 'experimentation', 'a b testing',
  ]],
  ['Languages', [
    'golang', 'rust', 'python', 'java', 'kotlin', 'swift', 'typescript', 'javascript', 'cpp', 'scala', 'ruby', 'elixir',
    'haskell', 'zig', 'compiler', 'programming language', 'type system', 'garbage collector', 'jvm',
  ]],
  ['Web and Mobile', [
    'web', 'browser', 'frontend', 'front end', 'css', 'html', 'react', 'nextjs', 'ios', 'android', 'mobile', 'swiftui',
    'react native', 'flutter', 'pwa', 'webassembly', 'accessibility', 'design system',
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
