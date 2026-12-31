import { test } from "node:test";
import assert from "node:assert/strict";
import { activeFilters, defaults } from "./filters.ts";

test("default filters leave the reader free of extra pills", () => {
  assert.deepEqual(activeFilters(defaults), []);
});

test("removing a filter keeps other applied choices", () => {
  const selected = {
    ...defaults,
    status: "unread",
    sort: "newest",
    area: "id",
  };
  assert.deepEqual(activeFilters(selected), ["status", "sort", "area"]);
  assert.deepEqual(activeFilters({ ...selected, sort: defaults.sort }), [
    "status",
    "area",
  ]);
});
