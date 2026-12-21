// Allocate display keys before combining the two catalogs. Reserve literal titles
// first so a generated "(mine)" suffix cannot shadow another subscription.
export function personalLabels(names: string[], reserved: ReadonlySet<string>) {
  const taken = new Set([...reserved, ...names]);
  return new Map(names.map((name) => {
    if (!reserved.has(name)) return [name, name];
    let label = name + ' (mine)';
    for (let n = 2; taken.has(label); n++) label = name + ' (mine ' + n + ')';
    taken.add(label);
    return [name, label];
  }));
}
