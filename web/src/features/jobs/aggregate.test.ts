import assert from "node:assert/strict";
import test from "node:test";
import { aggregate, type Row } from "./aggregate.ts";

test("compare complete UTC weeks, count unique skill pairs and classify only explicit seniority", () => {
  const row: Row = {
    day: "2026-10-31",
    title: "Senior Software Engineer",
    company: "A",
    skills: ["go", "docker", "go"],
    observation: {
      has_description: true,
      has_responsibility_candidates: true,
      responsibilities: { review: "Review pull requests." },
    },
    qualified: true,
  };
  const stats = aggregate(
    [
      row,
      { ...row, day: "2026-11-01" },
      { ...row, day: "2026-10-01" },
      { ...row, day: "2026-10-22", title: "Senior Junior Developer" },
    ],
    4,
    Date.parse("2026-11-01T16:30:00Z"),
  );
  assert.equal(stats.current.posts, 2);
  assert.equal(stats.previous.posts, 1);
  assert.equal(stats.companies, 1);
  assert.equal(stats.current.skills.go, 2);
  assert.equal(stats.pairs.go.docker, 2);
  assert.equal(stats.levels.Senior.posts, 1);
  assert.equal(stats.levels.Junior.posts, 0);
  assert.equal(stats.weekly[3].posts, 1);
  assert.equal(stats.quality.matched, 2);
});
