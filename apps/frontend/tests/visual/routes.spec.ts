// Visual baselines (GET-596): each route as the preview fixture world renders it.
// The page list mirrors the interface refresh boards; add a route here when a page is added.
import { expect, test } from "@playwright/test";
import { NOW } from "../../playwright.config";

const ROUTES: [name: string, path: string][] = [
  ["home", "/"],
  ["accounts", "/accounts"],
  ["contacts", "/contacts"],
  ["account", "/accounts/c1"],
  ["deal", "/accounts/c1/deals/dl-01"],
  ["automations", "/automations"],
  ["ui-gallery", "/ui-gallery.html"],
];

test.beforeEach(async ({ page }, info) => {
  const dark = info.project.name.includes("dark");
  const desktop = info.project.name.startsWith("desktop");
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(
    ({ theme, desktop }) => {
      try {
        // No cookie banner and the theme under test. On desktop the sidebar is open; on a
        // phone it is left to the app, which collapses it under 900px.
        localStorage.setItem("root_cookie_consent", JSON.stringify({ consent: "essential", timestamp: "2026-10-01T00:00:00Z" }));
        localStorage.setItem("root-theme", theme);
        if (desktop) localStorage.setItem("root.sidebar.collapsed", "false");
      } catch {
        /* ignore */
      }
    },
    { theme: dark ? "dark" : "light", desktop },
  );
});

for (const [name, path] of ROUTES) {
  test(name, async ({ page }, info) => {
    const url = info.project.name.includes("dark") && path.endsWith(".html") ? `${path}?theme=dark` : path;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    // Never capture a loader: wait until no "Loading…" text is left (a route whose data never
    // arrives fails here instead of baselining a spinner), then let the first render settle.
    await page.waitForFunction(() => !/\bLoading\b/.test(document.body.innerText), null, { timeout: 10_000 });
    await page.waitForTimeout(600);
    await expect(page).toHaveScreenshot(`${name}.png`);
  });
}

// Invite teammates (GET-600): two addresses typed, then the result of sending them.
test("invite-modal", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-light", "one view is enough");
  await page.goto("/", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("button", { name: "Invite teammates" }).click();
  await page.keyboard.type("maya@root.example, jonas@root.example,");
  await page.waitForTimeout(300);
  await expect(page).toHaveScreenshot("invite-modal.png");
  await page.keyboard.press("Meta+Enter");
  await page.getByText("Email sent").waitFor();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("invite-sent.png");
});

// Home's "Waiting on you" (GET-603): one follow-up open, with its email, deal change and tasks.
test("home-waiting-open", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-light", "one view is enough");
  await page.goto("/", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("button", { name: /Halcyon Retail Group/ }).click();
  await page.getByRole("button", { name: /Halcyon Retail Group/ }).evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("home-waiting-open.png");
});

// Accounts (GET-605): a row's actions menu open.
test("accounts-row-menu", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-light", "one view is enough");
  await page.goto("/accounts", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  const row = page.locator("tbody tr").first();
  await row.hover();
  await row.getByRole("button", { name: "Account actions" }).click();
  await page.waitForTimeout(300);
  await expect(page).toHaveScreenshot("accounts-row-menu.png");
});

// The record's Intel tab with a topic open (GET-610).
test("account-intel", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-light", "desktop only");
  await page.goto("/accounts/c1", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("tab", { name: /^Intel/ }).click();
  await page.getByRole("option", { name: /Security review timing/ }).click();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("account-intel.png");
});

// Hover previews on the record pages (GET-611): a deal from the account, the account from a deal.
test("record-preview", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-light", "desktop only");
  await page.goto("/accounts/c1", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.locator("aside").getByText("Platform", { exact: true }).hover();
  await page.getByText("Last activity", { exact: true }).last().waitFor();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("record-preview-deal.png");
  await page.goto("/accounts/c1/deals/dl-01", { waitUntil: "networkidle" });
  await page.locator("aside").getByText("Meridian Analytics", { exact: true }).hover();
  await page.getByText("Open pipeline", { exact: true }).waitFor();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("record-preview-account.png");
});

// Sources on the record (GET-612): an Intel fact's call, open in the source dock on the quoted line.
test("record-source-dock", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-light", "desktop only");
  await page.goto("/accounts/c1", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("tab", { name: /^Intel/ }).click();
  await page.getByRole("option", { name: /Security review timing/ }).click();
  await page.getByRole("button", { name: "Open the call" }).first().click();
  await page.getByText("Meridian security review", { exact: true }).waitFor();
  await page.waitForTimeout(500);
  await expect(page).toHaveScreenshot("record-source-dock.png");
});

// Automations (GET-616): the Run history tab, numbers on top and the runs table.
test("automations-history", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-light", "one view is enough");
  await page.goto("/automations", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("tab", { name: /Run history/ }).click();
  await page.getByRole("table", { name: "Run history" }).waitFor();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("automations-history.png");
});

// Hover previews on the list pages (GET-646): an account's card from a Pipeline list row, opened
// Previous and next on a record (GET-650): a deal opened from the Pipeline board says where it
// The person record on the record layout (GET-655): the same two panes, tabs and cards as the
// account and the deal.
test("person-record", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-light", "one view is enough");
  await page.goto("/contacts/p1", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => !/\bLoading\b/.test(document.body.innerText), null, { timeout: 10_000 });
  await page.waitForTimeout(600);
  await expect(page).toHaveScreenshot("person-record.png");
});

// Polish pass (GET-656): the pipeline picker is the shared select, so it opens like every other
// Polish pass (GET-657): Settings → Members, no page title of its own, the shared Select in the
// invite row and one plain style for every access value.
test("settings-members", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-light", "one view is enough");
  await page.goto("/settings?section=members", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.getByText("Jordan Reyes").waitFor();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("settings-members.png");
});

// Polish round 2 (GET-658): the account's Activity tab in the search palette's list language (one
// hairline card, inset rows led by the tool's logo, no lines between them).
test("account-activity", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-light", "one view is enough");
  await page.goto("/accounts/c1", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("tab", { name: /^Activity/ }).click();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("account-activity.png");
});

// The Priorities inbox (GET-678, GET-681): the panel open on a meeting's wrap-up, read in place on
// To approve (GET-681): a draft an automation wrote, waiting on your yes, read in place: who drafted
// To approve, an automation's run (GET-737): on the Workspace plan its review is in Priorities —