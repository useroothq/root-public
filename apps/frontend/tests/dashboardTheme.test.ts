// Dashboards follow the app's theme (GET-1384): the frame starts in the app's theme, switches when it
// changes, and the tile kit and charts paint with tokens that have a light and a dark value.
//
// Run: node --test apps/frontend/tests/dashboardTheme.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ARTIFACT_UI_CSS } from "../src/lib/artifactStyles.ts";

// dashboardRuntime.ts imports its siblings the bundler's way (no extension); load a copy that names them.
const lib = new URL("../src/lib/", import.meta.url);
const src = readFileSync(new URL("dashboardRuntime.ts", lib), "utf8").replace(/from '\.\/(\w+)'/g, (_, m) => `from '${new URL(`${m}.ts`, lib).href}'`);
const tmp = join(mkdtempSync(join(tmpdir(), "dash-")), "dashboardRuntime.ts");
writeFileSync(tmp, src);
const { dashboardDocument, dashboardTheme } = await import(pathToFileURL(tmp).href);
import { artifactChartRuntime } from "../src/lib/artifactCharts.ts";

const inner = (doc: string) => JSON.parse(/child\.srcdoc = (".*?");\n/s.exec(doc)![1]) as string;

test("the frame starts in the app's theme", () => {
  assert.match(inner(dashboardDocument("<p>x</p>", "c1", undefined, "dark")), /^<!doctype html><html data-theme="dark">/);
  assert.match(inner(dashboardDocument("<p>x</p>", "c1")), /^<!doctype html><html data-theme="light">/, "light when none is given");
  assert.equal(dashboardTheme("system"), "light");
  assert.equal(dashboardTheme("dark"), "dark");
});

test("a theme change reaches the inner frame, which switches without reloading", () => {
  const doc = dashboardDocument("<p>x</p>", "c1", undefined, "light");
  assert.match(doc, /\['response','snapshot-request','theme'\]\.includes\(event\.data\.kind\)/, "the outer frame forwards it");
  const page = inner(doc);
  assert.match(page, /kind !== 'theme'\) return;/);
  assert.match(page, /document\.documentElement\.dataset\.theme = next;/);
  assert.match(page, /theme: \(\) =>/, "ownable.theme() says which");
});

test("the frame has no fixed white background: page, tiles and text are tokens", () => {
  const page = inner(dashboardDocument("<p>x</p>", "c1"));
  assert.doesNotMatch(page, /html,body\{margin:0;[^}]*background:#fff/);
  assert.doesNotMatch(ARTIFACT_UI_CSS.replace(/:root[^{]*\{[^}]*\}/g, ""), /#[0-9a-f]{3,6}\b|\bwhite\b(?!-space)/i, "every colour outside the token blocks is a token");
  for (const t of ["--o-bg", "--o-tile", "--o-text", "--o-muted", "--o-border", "--o-grid", "--o-axis", "--o-c1"]) {
    assert.match(ARTIFACT_UI_CSS, new RegExp(`:root\\{[^}]*${t}:`), `${t} has a light value`);
    assert.match(ARTIFACT_UI_CSS, new RegExp(`:root\\[data-theme=dark\\]\\{[^}]*${t}:`), `${t} has a dark value`);
  }
});

test("charts paint axes, grid, series and legend with the theme's tokens", () => {
  const kit = artifactChartRuntime();
  const bar = kit.barSvg({ labels: ["a", "b"], series: [{ name: "Won", values: [1, 2] }, { name: "Lost", values: [2, 1] }] }, 400, 200);
  assert.match(bar, /style="fill:var\(--o-c1,#5b9cf0\)"/);
  assert.match(bar, /style="stroke:var\(--o-grid,#efeeeb\)"/);
  assert.match(bar, /style="fill:var\(--o-axis,#9b978f\)"/);
  assert.match(bar, /<i style="background:var\(--o-c2,#bfd6f6\)">/);
  const line = kit.lineSvg({ labels: ["a", "b"], series: [{ name: "x", values: [1, 2] }] }, 400, 200);
  assert.match(line, /style="stroke:var\(--o-c1,#5b9cf0\)"/);
  assert.match(line, /style="stop-color:var\(--o-c1,#5b9cf0\)"/);
  // A dashboard's own colours still work, and cannot break out of the style attribute.
  const own = kit.barSvg({ labels: ["a"], series: [{ name: "x", values: [1] }], colors: ['#123456"><script>'] }, 300, 200);
  assert.match(own, /style="fill:#123456script"/);
});
