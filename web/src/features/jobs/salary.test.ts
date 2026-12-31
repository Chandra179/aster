import assert from "node:assert/strict";
import test from "node:test";

import { jobPay } from "./salary.ts";

test("formats structured ranges and bounds without guessing a currency or period", () => {
  const title = "Backend Engineer";
  const salary = {
    min: 120000,
    max: 150000,
    currency: "USD",
    period: "annual",
  };
  assert.deepEqual(
    jobPay({ title, salary, description: "Salary: USD 90,000" }),
    {
      value: "$120,000–$150,000 / year",
      note: "From the source salary field",
    },
  );
  assert.equal(
    jobPay({ title, salary: { max: 150000, currency: "eur" } })?.value,
    "Up to €150,000",
  );
  assert.equal(
    jobPay({ title, salary: { max: 150000, currency: "€" } })?.value,
    "Up to €150,000",
  );
  assert.equal(
    jobPay({
      title,
      salary: { min: 22.5, period: "per hour", currency: "CAD" },
    })?.value,
    "From CA$22.5 / hour",
  );
  assert.equal(
    jobPay({ title, salary: { min: 115000, max: 160000 } })?.value,
    "115,000–160,000 · Currency unspecified",
  );
  assert.equal(
    jobPay({ title, salary: { min: 115000, currency: "XXX" } })?.value,
    "From 115,000 · Currency unspecified",
  );
  assert.equal(
    jobPay({ title, salary: { ...salary, text: "Rp 10 juta" } })?.value,
    "Rp 10 juta",
  );
});

test("uses the supplied currency for numeric salary text and preserves existing symbols", () => {
  const title = "Frontend Engineer";
  assert.equal(
    jobPay({ title, salary: { text: "From 70,000", currency: "GBP" } })?.value,
    "From £70,000",
  );
  assert.equal(
    jobPay({ title, salary: { text: "115,000–160,000" } })?.value,
    "115,000–160,000 · Currency unspecified",
  );
  assert.equal(
    jobPay({ title, salary: { text: "€70,000–€80,000" } })?.value,
    "€70,000–€80,000",
  );
});

test("shows quoted salary and negotiation from explicit pay text", () => {
  const title = "Frontend Engineer";
  assert.deepEqual(
    jobPay({
      title,
      description: "### **薪資（年薪）：NT$850,000–1,200,000**",
    }),
    {
      value: "NT$850,000–1,200,000 (年薪)",
      note: "From the job description",
    },
  );
  assert.equal(
    jobPay({
      title,
      description:
        "## Salary Expectation\n• Up to 50,000,000 VND gross per month",
    })?.value,
    "Up to 50,000,000 VND gross per month",
  );
  assert.equal(
    jobPay({ title, description: "Salary\nOpen to negotiation" })?.value,
    "Open to negotiation",
  );
  assert.equal(
    jobPay({ title, description: "Salary: 115,000–160,000" })?.value,
    "115,000–160,000 · Currency unspecified",
  );
  assert.deepEqual(jobPay({ title: "[$5000] Full-stack Engineer" }), {
    value: "$5000",
    note: "From the job title",
  });
});

test("omits the element's data when there is no usable pay", () => {
  const title = "Engineer";
  for (const text of [
    "",
    "  ",
    "—",
    "N/A",
    "Salary: not disclosed",
    "Unpaid",
    "Competitive",
  ]) {
    assert.equal(
      jobPay({
        title,
        salary: { text, min: 0, currency: "USD", period: "annual" },
      }),
      undefined,
      text,
    );
  }
  assert.equal(jobPay({ title, salary: { text: "USD 0 / year" } }), undefined);
  for (const description of [
    "Manage a USD 1,000,000 budget.",
    "Salary reviews every 6 months.",
    "Salary: 10% bonus",
    "Salary: -50000",
    "Salary: USD 80,000\nSalary: USD 100,000",
  ]) {
    assert.equal(jobPay({ title, description }), undefined, description);
  }
});
