// Putting branding on the page (GET-1231): no flash, no leak between workspaces, nothing touched
// when a workspace is unbranded. Runs against a tiny stand-in for document and localStorage.
//
// Run: node --test apps/frontend/tests/brandingApply.test.ts

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

type El = { id: string; tag: string; textContent: string; rel: string; href: string; attrs: Record<string, string>; remove(): void;
  setAttribute(k: string, v: string): void; getAttribute(k: string): string | null; removeAttribute(k: string): void; dataset: Record<string, string> };

function makeEl(tag: string, parent: El[]): El {
  const el: El = {
    id: "", tag, textContent: "", rel: "", href: "", attrs: {}, dataset: {},
    remove() { const i = parent.indexOf(el); if (i >= 0) parent.splice(i, 1); },
    setAttribute(k, v) { el.attrs[k] = v; if (k === "href") el.href = v; },
    getAttribute(k) { return k in el.attrs ? el.attrs[k] : null; },
    removeAttribute(k) { delete el.attrs[k]; },
  };
  return el;
}

let head: El[];
let rootAttrs: Record<string, string>;
let store: Map<string, string>;
function install() {
  head = [];
  rootAttrs = {};
  store = new Map();
  const icon = makeEl("link", head);
  icon.rel = "icon"; icon.setAttribute("href", "/root-mark.svg"); icon.setAttribute("type", "image/svg+xml");
  head.push(icon);
  (globalThis as any).document = {
    title: "Root",
    head: { appendChild: (el: El) => { head.push(el); return el; } },
    documentElement: {
      setAttribute: (k: string, v: string) => { rootAttrs[k] = v; },
      removeAttribute: (k: string) => { delete rootAttrs[k]; },
    },
    getElementById: (id: string) => head.find((e) => e.id === id) ?? null,
    createElement: (tag: string) => makeEl(tag, head),
    querySelectorAll: () => head.filter((e) => e.tag === "link" && (e.rel === "icon" || e.rel === "apple-touch-icon")),
  };
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
}

const { applyBranding, applyCachedBranding, cacheBranding, readCachedBranding, setBrandingEnabled } = await import("../src/lib/branding/apply.ts");
const style = () => head.find((e) => e.id === "ownable-branding");

// Branding is off in the product (GET-1366); these pin how it behaves when switched on.
beforeEach(() => { install(); setBrandingEnabled(true); applyBranding({}); });

test("branding off (the default): a saved brand paints nothing, Root's look stays", () => {
  setBrandingEnabled(false);
  applyBranding({ accent: "#dc2626", font: "manrope", browser_tab: true, icon: "https://example.com/i.png" }, { workspaceName: "Harborline" });
  assert.equal(style(), undefined);
  assert.equal("data-branded" in rootAttrs, false);
  assert.equal((globalThis as any).document.title, "Root");
  assert.equal(head[0].getAttribute("href"), "/root-mark.svg");
});


test("unbranded: no stylesheet, no attribute, title and favicon untouched", () => {
  applyBranding({}, { workspaceName: "Harborline" });
  assert.equal(style(), undefined);
  assert.equal("data-branded" in rootAttrs, false);
  assert.equal((globalThis as any).document.title, "Root");
  assert.equal(head[0].getAttribute("href"), "/root-mark.svg");
  assert.equal(head.some((e) => e.id === "ownable-branding-font"), false);
});

test("branded: the stylesheet and attribute go on; clearing takes them off again", () => {
  applyBranding({ accent: "#2563eb", font: "manrope" });
  assert.match(style()!.textContent, /--primary: /);
  assert.equal("data-branded" in rootAttrs, true);
  assert.match(head.find((e) => e.id === "ownable-branding-font")!.href, /Manrope/);
  applyBranding({});
  assert.equal(style(), undefined);
  assert.equal("data-branded" in rootAttrs, false);
  assert.equal(head.some((e) => e.id === "ownable-branding-font"), false);
});

test("browser tab: the workspace's name and icon, and back to Root's when turned off", () => {
  const icon = "data:image/png;base64,iVBORw0KGgo=";
  applyBranding({ browser_tab: true, icon }, { workspaceName: "Harborline" });
  assert.equal((globalThis as any).document.title, "Harborline");
  assert.equal(head[0].getAttribute("href"), icon);
  assert.equal(head[0].getAttribute("type"), null);
  applyBranding({ icon }, { workspaceName: "Harborline" });
  assert.equal((globalThis as any).document.title, "Root");
  assert.equal(head[0].getAttribute("href"), "/root-mark.svg");
  assert.equal(head[0].getAttribute("type"), "image/svg+xml");
});

test("before the first render, only the SELECTED workspace's cached brand paints", () => {
  cacheBranding("ws-a", { accent: "#2563eb" }, "Harborline");
  cacheBranding("ws-b", { accent: "#16a34a" }, "Fernpoint");
  store.set("selectedWorkspaceId", "ws-b");
  applyCachedBranding();
  const css = style()!.textContent;
  // #16a34a is hue ~142; #2563eb is hue ~221.
  assert.match(css, /--primary: 142/);
  assert.doesNotMatch(css, /--primary: 221/);
});

test("a workspace with no brand has no cache entry, so the next load paints Root", () => {
  cacheBranding("ws-a", { accent: "#2563eb" }, "Harborline");
  cacheBranding("ws-a", {}, "Harborline");
  assert.equal(readCachedBranding("ws-a"), null);
  store.set("selectedWorkspaceId", "ws-a");
  applyCachedBranding();
  assert.equal(style(), undefined);
});

test("a corrupt cache never breaks the boot", () => {
  store.set("selectedWorkspaceId", "ws-a");
  store.set("ownable.branding.ws-a", "{not json");
  assert.doesNotThrow(() => applyCachedBranding());
  assert.equal(style(), undefined);
});
