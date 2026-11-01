// What an environment post is about, from its title and summary: one topic per post, picked by word lists like the
// blog topics in categories.ts. It runs in the browser (no stored column, no Worker CPU), so the lists can change
// without re-reading any feed. A post nothing matches goes under "Other". A word in the title counts three times as
// much as one in the summary; a tie goes to the more specific topic.
const FINE_RULES: [topic: string, words: string[]][] = [
  ['Wildfires', ['wildfire', 'forest fire', 'bushfire', 'brushfire', 'burn scar', 'fire season', 'blaze', 'firefighter', 'smoke plume']],
  ['Air quality', [
    'air quality', 'air pollution', 'carbon monoxide', 'nitrogen dioxide', 'ozone', 'smog', 'particulate', 'pm2.5', 'pm10',
    'aerosol', 'soot', 'haze', 'toxic air', 'dirty air', 'sulfur dioxide', 'methane leak',
  ]],
  ['Extreme weather', [
    'hurricane', 'typhoon', 'cyclone', 'storm', 'flood', 'drought', 'heatwave', 'heat wave', 'extreme heat', 'monsoon',
    'tornado', 'landslide', 'cold snap', 'extreme weather', 'el nino', 'la nina', 'wildfire weather',
  ]],
  ['Climate science', [
    'climate change', 'climate crisis', 'global warming', 'warming', 'warmed', 'warmer', 'hotter', 'temperature', 'heat',
    'climate science', 'climate model', 'tipping point', 'ice age', 'record heat', 'hottest',
  ]],
  ['Oceans and ice', [
    'ocean', 'sea level', 'coral', 'marine', 'fisheries', 'fishing', 'reef', 'glacier', 'ice sheet', 'sea ice', 'arctic',
    'antarctic', 'polar', 'permafrost', 'coastal', 'whale', 'shark', 'seabed', 'deep sea', 'plastic pollution',
  ]],
  ['Forests and land', [
    'forest', 'deforestation', 'rainforest', 'amazon', 'logging', 'peatland', 'mangrove', 'soil', 'agriculture', 'farming',
    'farmland', 'mining', 'land use', 'palm oil', 'reforestation', 'savanna', 'wetland', 'desertification', 'indigenous land',
  ]],
  ['Biodiversity', [
    'biodiversity', 'species', 'extinction', 'endangered', 'wildlife', 'poaching', 'conservation', 'habitat', 'ecosystem',
    'pollinator', 'bird', 'elephant', 'tiger', 'orangutan', 'jaguar', 'primate', 'amphibian', 'protected area',
    'nature loss', 'nature recovery', 'nature restoration', 'nature reserve', 'rewilding', 'beetle', 'insect', 'butterfly', 'damselfly',
    'dragonfly', 'rhino', 'cheetah', 'lemur', 'leopard', 'giraffe', 'turtle', 'frog', 'wolf', 'birding', 'primates', 'wild animals',
  ]],
  ['Pollution and waste', [
    'pollution', 'pollutant', 'microplastic', 'plastic', 'e-waste', 'electronic waste', 'waste', 'wastewater', 'spill', 'oil spill',
    'toxic', 'contamination', 'contaminated', 'landfill', 'recycling', 'pesticide', 'sewage', 'pfas', 'forever chemical',
  ]],
  ['Water', ['water', 'river', 'lake', 'groundwater', 'aquifer', 'dam', 'drinking water', 'sanitation', 'irrigation', 'freshwater']],
  ['Emissions and energy', [
    'emissions', 'emission', 'greenhouse gas', 'carbon', 'co2', 'methane', 'net zero', 'net-zero', 'decarbonis', 'decarboniz',
    'fossil fuel', 'coal', 'oil and gas', 'solar', 'wind power', 'wind farm', 'renewable', 'electric vehicle', 'battery',
    'nuclear', 'hydrogen', 'power plant', 'energy transition', 'lng', 'carbon capture', 'carbon market', 'offset', 'energy', 'electricity', 'power grid', 'data center', 'data centre', 'energy crisis',
    'heating oil',
  ]],
  ['Climate policy', [
    'cop2', 'cop3', 'cop1', 'unfccc', 'paris agreement', 'climate talks', 'climate summit', 'climate finance', 'loss and damage',
    'treaty', 'negotiat', 'ndc', 'climate policy', 'climate law', 'climate target', 'ipcc', 'subsidy', 'subsidies', 'climate fund',
    'climate action', 'lawsuit', 'ruling', 'court', 'minister', 'government', 'epa', 'congress', 'midterm', 'election',
  ]],
];

// The word lists above are kept fine-grained so they stay easy to read and to split again, but the chips are the four groups
// below: with about 15 posts a day, ten topics left most with one or two rows. A group's words are all its members' words.
// `tie` is who wins when two groups score the same: the narrow topics first, the broad one whose words ("energy", "carbon")
// turn up everywhere last. The groups are listed in chip order.
const GROUPS: { name: string; members: string[]; tie: number }[] = [
  { name: 'Nature and land', members: ['Biodiversity', 'Forests and land', 'Oceans and ice'], tie: 2 },
  { name: 'Energy and policy', members: ['Emissions and energy', 'Climate policy'], tie: 3 },
  { name: 'Climate and weather', members: ['Climate science', 'Extreme weather', 'Wildfires'], tie: 0 },
  { name: 'Pollution and water', members: ['Pollution and waste', 'Water', 'Air quality'], tie: 1 },
];
// The fine topics, and the group each belongs to (used to read the fine labels in worker/eval/environment-labels.json). A
// member name that matches no fine list is left out here, not thrown on: this module loads with the page, and
// environment-topics.test.ts checks that every fine topic has exactly one group.
export const ENV_FINE_TOPICS = FINE_RULES.map(([t]) => t);
export const ENV_GROUP_OF: Record<string, string> = Object.fromEntries(GROUPS.flatMap((g) => g.members.map((m) => [m, g.name])));
const RULES: [topic: string, words: string[]][] = GROUPS.map((g) => [
  g.name,
  [...new Set(g.members.flatMap((m) => FINE_RULES.find(([t]) => t === m)?.[1] ?? []))],
]);
const TIE = new Map(GROUPS.map((g) => [g.name, g.tie]));

export const ENV_TOPICS = [...RULES.map(([t]) => t), 'Other'];

const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A word matches whole (with an optional plural s); a word ending in a stem marker is not needed: roots like "negotiat"
// are written as prefixes below by leaving the end open.
const PREFIX = new Set(['negotiat', 'decarbonis', 'decarboniz', 'cop1', 'cop2', 'cop3']);
const matchers = RULES.map(([topic, words]) => ({
  topic,
  re: words.map((w) => new RegExp(`(?<![a-z0-9])${escape(w)}${PREFIX.has(w) ? '' : 's?(?![a-z0-9])'}`, 'g')),
}));

const hits = (text: string, res: RegExp[]) => res.reduce((n, re) => n + (text.match(re)?.length ?? 0), 0);

// How many topics one post may have. 1 gives every post a single topic (the first version of the chips); 2 lets a post about
// wildfire smoke sit under both Climate and weather and Pollution and water. A post under two topics is counted under both chips.
export const MAX_ENV_TOPICS = 2;
// The best topic always counts (any hit). Another one needs this score (a title word, or three summary words)...
const MIN_EXTRA_SCORE = 3;
// ...and at least this share of the best topic's score.
const EXTRA_SHARE = 0.5;

// The topics a post is about, best first; ['Other'] when no word matches.
export function envTopics(item: { title: string; summary?: string }, max = MAX_ENV_TOPICS): string[] {
  const title = item.title.toLowerCase();
  const summary = (item.summary ?? '').toLowerCase();
  // A tie goes to the more specific group (its `tie` rank), not the chip order: "carbon monoxide" is Pollution and water even though
  // "carbon" alone scores for Energy and policy.
  const scored = matchers
    .map(({ topic, re }) => ({ topic, score: hits(title, re) * 3 + Math.min(hits(summary, re), 3) }))
    .filter((t) => t.score > 0)
    .sort((a, b) => b.score - a.score || TIE.get(a.topic)! - TIE.get(b.topic)!);
  if (!scored.length) return ['Other'];
  const top = scored[0]!.score;
  return scored.filter((t, i) => i === 0 || (t.score >= MIN_EXTRA_SCORE && t.score >= top * EXTRA_SHARE)).slice(0, Math.max(1, max)).map((t) => t.topic);
}

// The main topic: the first of envTopics.
export const envTopic = (item: { title: string; summary?: string }): string => envTopics(item, 1)[0]!;
