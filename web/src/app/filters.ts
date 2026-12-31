export const defaults = {
  status: "all",
  sort: "default",
  area: "",
  keyword: "",
};
export type Filters = typeof defaults;
export function activeFilters(filters: Filters) {
  return (Object.keys(defaults) as (keyof Filters)[]).filter(
    (k) => filters[k] !== defaults[k],
  );
}
