// What an environment post is about, from its title and summary: one topic per post, picked by word lists like the
// blog topics in categories.ts. It runs in the browser (no stored column, no Worker CPU), so the lists can change
// without re-reading any feed. A post nothing matches goes under "Other". A word in the title counts three times as
// much as one in the summary; a tie goes to the topic listed first.
const RULES: [topic: string, words: string[]][] = [
  ['Wildfires', ['wildfire', 'forest fire', 'bushfire', 'brushfire', 'burn scar', 'fire season', 'blaze', 'firefighter', 'smoke plume']],
  ['Air quality', [
    'air quality', 'air pollution', 'carbon monoxide', 'nitrogen dioxide', 'ozone', 'smog', 'particulate', 'pm2.5', 'pm10',
    'aerosol', 'soot', 'haze', 'toxic air', 'dirty air', 'sulfur dioxide', 'methane leak',
  ]],
  ['Extreme weather', [
    'hurricane', 'typhoon', 'cyclone', 'storm', 'flood', 'drought', 'heatwave', 'heat wave', 'extreme heat', 'monsoon',
    'tornado', 'landslide', 'cold snap', 'extreme weather', 'el nino', 'la nina', 'wildfire weather',
  ]],
  ['Oceans and ice', [
    'ocean', 'sea level', 'coral', 'marine', 'fisheries', 'fishing', 'reef', 'glacier', 'ice sheet', 'sea ice', 'arctic',
    'antarctic', 'polar', 'permafrost', 'coastal', 'whale', 'shark', 'seabed', 'deep sea', 'plastic pollution',
  ]],
  ['Forests and land', [
    'forest', 'deforestation', 'rainforest', 'amazon', 'logging', 'peatland', 'mangrove', 'soil', 'agriculture', 'farming',
    'farmland', 'land use', 'palm oil', 'reforestation', 'savanna', 'wetland', 'desertification', 'indigenous land',
  ]],
  ['Biodiversity', [
    'biodiversity', 'species', 'extinction', 'endangered', 'wildlife', 'poaching', 'conservation', 'habitat', 'ecosystem',
    'pollinator', 'bird', 'elephant', 'tiger', 'orangutan', 'jaguar', 'primate', 'amphibian', 'protected area',
  ]],
  ['Water', ['water', 'river', 'lake', 'groundwater', 'aquifer', 'dam', 'drinking water', 'sanitation', 'irrigation', 'freshwater']],
  ['Emissions and energy', [
    'emissions', 'emission', 'greenhouse gas', 'carbon', 'co2', 'methane', 'net zero', 'net-zero', 'decarbonis', 'decarboniz',
    'fossil fuel', 'coal', 'oil and gas', 'solar', 'wind power', 'wind farm', 'renewable', 'electric vehicle', 'battery',
    'nuclear', 'hydrogen', 'power plant', 'energy transition', 'lng', 'carbon capture', 'carbon market', 'offset',
  ]],
  ['Climate policy', [
    'cop2', 'cop3', 'cop1', 'unfccc', 'paris agreement', 'climate talks', 'climate summit', 'climate finance', 'loss and damage',
    'treaty', 'negotiat', 'ndc', 'climate policy', 'climate law', 'climate target', 'ipcc', 'subsidy', 'subsidies', 'climate fund',
    'climate action', 'lawsuit', 'ruling', 'court', 'minister', 'government',
  ]],
];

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

export function envTopic(item: { title: string; summary?: string }): string {
  const title = item.title.toLowerCase();
  const summary = (item.summary ?? '').toLowerCase();
  let best = 'Other';
  let top = 0;
  for (const { topic, re } of matchers) {
    const score = hits(title, re) * 3 + Math.min(hits(summary, re), 3);
    if (score > top) {
      top = score;
      best = topic;
    }
  }
  return best;
}
