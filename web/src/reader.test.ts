import { test } from "node:test";
import assert from "node:assert/strict";
import { fresh, suggestions, save, safeURL } from "./reader.ts";
import type { Item } from "./types.ts";
test("only deliberate repeated signals suggest an interest", () => {
  const r = fresh();
  r.read = ["Go", "Go"];
  r.searches = ["Go"];
  assert.deepEqual(suggestions(r), []);
  r.searches.push("go");
  assert.deepEqual(suggestions(r), ["go"]);
  assert.deepEqual(r.profile.interests, []);
  r.dismissed = ["go"];
  assert.deepEqual(suggestions(r), []);
});
test("saved job keeps its snapshot until removed", () => {
  const job: Item = {
    id: "jobs:1",
    kind: "jobs",
    title: "Engineer",
    description: "",
    source: "Team",
    url: "https://example.org",
    published: "",
    topics: [],
    details: { salary: 50 },
  };
  const result = save([], job);
  job.details!.salary = 100;
  assert.equal(result[0].details?.salary, 50);
  assert.deepEqual(save(result, job), []);
});
test("unsafe links are suppressed", () =>
  assert.equal(safeURL("javascript:alert(1)"), undefined));
import { mergeGuest } from "./reader.ts";
test("guest import keeps the account's location and excludes guest searches", () => {
  const account = fresh(),
    guest = fresh();
  account.profile.location = "Jakarta";
  guest.profile.location = "Bandung";
  guest.profile.interests = ["Go"];
  guest.searches = ["private search"];
  const result = mergeGuest(account, guest);
  assert.equal(result.profile.location, "Jakarta");
  assert.deepEqual(result.searches, []);
  assert.deepEqual(result.profile.interests, ["Go"]);
  assert.deepEqual(account.profile.interests, []);
});
import { matchesItem, contextLine } from "./reader.ts";
test("reader filters saved snapshots across fields without changing the source", () => {
  const row: Item = {
    id: "jobs:9",
    title: "Engineer",
    kind: "jobs",
    location: "Jakarta",
    source: "Sample",
    topics: ["Go"],
    published: "",
    url: "",
    description: "",
    details: { job: { workplace_type: "remote" } },
  };
  assert.ok(matchesItem(row, "GO Jakarta"));
  assert.ok(!matchesItem(row, "Go London"));
  assert.equal(contextLine(row), "Jakarta · remote");
});
