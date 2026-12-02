// The artifact chart kit (GET-1324): numbers read the way the tiles show them, axes land on round
// values, and the charts carry a tooltip for every point.
//
// Run: node --test apps/frontend/tests/artifactCharts.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { artifactChartRuntime } from "../src/lib/artifactCharts.ts";

const kit = artifactChartRuntime();

test("money, percent and plain numbers read short", () => {
  assert.equal(kit.fmt(3_140_000, "money"), "$3.14M");
  assert.equal(kit.fmt(-530_000, "money"), "-$530K");
  assert.equal(kit.fmt(24, "percent"), "24%");
  assert.equal(kit.fmt(1200, "number"), "1.2K");
  assert.equal(kit.fmt(null, "money"), "—");
});

test("a line axis hugs the data; a bar axis starts at zero", () => {
  assert.deepEqual(kit.ticks(3_020_000, 3_950_000, false), [3_000_000, 3_200_000, 3_400_000, 3_600_000, 3_800_000, 4_000_000]);
  assert.equal(kit.ticks(3_000_000, 3_600_000, true)[0], 0);
  assert.ok(kit.ticks(5, 5, false).length > 1, "a flat series still gets an axis");
});

test("a line chart draws every series, a shaded area, and one hover target per label", () => {
  const svg = kit.lineSvg({ labels: ["Jul", "Aug", "Sep"], series: [{ name: "Forecast", values: [3.02e6, 3.4e6, 3.15e6] }], format: "money" }, 600, 240);
  assert.match(svg, /linearGradient/);
  assert.equal((svg.match(/class="ownable-hit"/g) ?? []).length, 3);
  assert.match(svg, /<title>Aug\nForecast: \$3\.4M<\/title>/);
  assert.doesNotMatch(svg, /NaN/);
});

test("a stacked bar chart draws each segment and a legend for several series", () => {
  const out = kit.barSvg({ labels: ["Jul 6", "Jul 13"], series: [{ name: "Closed won", values: [3e5, 7e5] }, { name: "Commit", values: [2.7e6, 2.5e6] }] , format: "money" }, 600, 240);
  assert.equal((out.match(/<rect x=/g) ?? []).length, 4);
  assert.match(out, /ownable-legend/);
  assert.match(out, /Closed won/);
  assert.doesNotMatch(out, /NaN/);
});

test("names and labels are escaped", () => {
  const svg = kit.lineSvg({ labels: ["<b>"], series: [{ name: "x", values: [1] }] }, 300, 200);
  assert.doesNotMatch(svg, /<b>/);
});

test("two area charts on one page never share a gradient", () => {
  const spec = { labels: ["a", "b"], series: [{ name: "x", values: [1, 2] }] };
  const id = (svg: string) => /linearGradient id="([^"]+)"/.exec(svg)?.[1];
  assert.notEqual(id(kit.lineSvg(spec, 300, 200)), id(kit.lineSvg(spec, 300, 200)));
});

test("count axes step in whole numbers (GET-1327)", () => {
  assert.deepEqual(kit.ticks(0, 1, true, true), [0, 1]);
  assert.ok(kit.ticks(0, 4, true, true).every((t: number) => Number.isInteger(t)));
  const svg = kit.barSvg({ labels: ["a", "b"], series: [{ name: "n", values: [0, 1] }], format: "number" }, 400, 200);
  assert.doesNotMatch(svg, />0\.\d</);
});
