import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterPaletteDeals,
  summarizeAccountDeals,
  sortAccountRows,
  type PaletteDealLike,
  type OpenDealSummaryItem,
  type WonDealSummaryItem,
} from "../src/lib/accountDeals.ts";

test("filterPaletteDeals matches name, company, domain and stage, skips implied account deals, ranks open first", () => {
  const deals: PaletteDealLike[] = [
    { id: "account", company_id: "c1", company_name: "Harborline", name: "Harborline", status: "open", stage: "Discovery", last_activity_at: "2026-12-05T10:00:00Z" },
    { id: "d-won", company_id: "c1", company_name: "Harborline", company_domain: "harborline.example", name: "Harborline Pilot", status: "won", stage: "Closed Won", value: 15000, last_activity_at: "2026-12-05T12:00:00Z" },
    { id: "d-old", company_id: "c1", company_name: "Harborline", company_domain: "harborline.example", name: "Harborline Annual", status: "open", stage: "Proposal", value: 45000, last_activity_at: "2026-12-02T10:00:00Z" },
    { id: "d-new", company_id: "c2", company_name: "Fernpoint", company_domain: "fernpoint.example", name: "Fernpoint Expansion", status: "open", stage: "Negotiation", value: 80000, last_activity_at: "2026-12-05T09:00:00Z" },
  ];

  const byCompany = filterPaletteDeals(deals, "harborline");
  assert.deepEqual(byCompany.map((d) => d.id), ["d-old", "d-won"]);

  const byStage = filterPaletteDeals(deals, "negotiation");
  assert.deepEqual(byStage.map((d) => d.id), ["d-new"]);

  const byDomain = filterPaletteDeals(deals, "fernpoint.example");
  assert.deepEqual(byDomain.map((d) => d.id), ["d-new"]);

  assert.deepEqual(filterPaletteDeals(deals, "   "), []);
});

test("summarizeAccountDeals classifies Open, At risk, Won, and None per account", () => {
  const open: OpenDealSummaryItem[] = [
    { dealId: "d1", companyId: "c-open", name: "Lumen Core", stageLabel: "Proposal", stageColor: "#6366f1", value: 30000, healthScore: 78 },
    { dealId: "d2", companyId: "c-open", name: "Lumen Add-on", stageLabel: "Discovery", stageColor: "#7c6cf0", value: 12000, healthScore: 65 },
    { dealId: "d3", companyId: "c-risk-verdict", name: "Fernpoint Renewal", stageLabel: "Negotiation", stageColor: "#d97706", value: 50000, verdict: { headline: { text: "Close date passed 30 days ago" } } },
    { dealId: "d4", companyId: "c-risk-health", name: "Northwind Platform", stageLabel: "Evaluation", stageColor: "#a06ae0", value: 20000, healthScore: 32 },
  ];
  const won: WonDealSummaryItem[] = [
    { companyId: "c-won", value: 40000 },
    { companyId: "c-open", value: 10000 },
  ];

  const summary = summarizeAccountDeals(open, won);

  const openAcc = summary.get("c-open")!;
  assert.equal(openAcc.openCount, 2);
  assert.equal(openAcc.openValue, 42000);
  assert.equal(openAcc.dealStatus, "Open");
  assert.equal(openAcc.primaryDeal?.dealId, "d1");
  assert.equal(openAcc.primaryDeal?.stageLabel, "Proposal");

  const verdictAcc = summary.get("c-risk-verdict")!;
  assert.equal(verdictAcc.atRisk, true);
  assert.equal(verdictAcc.dealStatus, "At risk");
  assert.equal(verdictAcc.riskReason, "Close date passed 30 days ago");

  const healthAcc = summary.get("c-risk-health")!;
  assert.equal(healthAcc.atRisk, true);
  assert.equal(healthAcc.dealStatus, "At risk");
  assert.equal(healthAcc.riskReason, "Health 32");

  const wonAcc = summary.get("c-won")!;
  assert.equal(wonAcc.openCount, 0);
  assert.equal(wonAcc.wonCount, 1);
  assert.equal(wonAcc.dealStatus, "Won");
  assert.equal(wonAcc.primaryDeal, null);
});

test("sortAccountRows sorts by open value, open deals, at risk, name, and last activity", () => {
  const open: OpenDealSummaryItem[] = [
    { dealId: "d1", companyId: "c-big", name: "Big", stageLabel: "Proposal", stageColor: "#6366f1", value: 90000, healthScore: 80 },
    { dealId: "d2", companyId: "c-many", name: "Many 1", stageLabel: "Discovery", stageColor: "#6366f1", value: 10000, healthScore: 70 },
    { dealId: "d3", companyId: "c-many", name: "Many 2", stageLabel: "Discovery", stageColor: "#6366f1", value: 15000, healthScore: 70 },
    { dealId: "d4", companyId: "c-risk", name: "Risky", stageLabel: "Negotiation", stageColor: "#d97706", value: 40000, healthScore: 25 },
  ];
  const summary = summarizeAccountDeals(open, []);
  const accounts = [
    { id: "c-none", name: "Alpha", lastActivityAt: "2026-12-05T12:00:00Z" },
    { id: "c-many", name: "Delta", lastActivityAt: "2026-12-03T12:00:00Z" },
    { id: "c-big", name: "Charlie", lastActivityAt: "2026-12-04T12:00:00Z" },
    { id: "c-risk", name: "Bravo", lastActivityAt: "2026-12-01T12:00:00Z" },
  ];

  assert.deepEqual(sortAccountRows(accounts, "activity", summary).map((a) => a.id), ["c-none", "c-big", "c-many", "c-risk"]);
  assert.deepEqual(sortAccountRows(accounts, "open_value", summary).map((a) => a.id), ["c-big", "c-risk", "c-many", "c-none"]);
  assert.deepEqual(sortAccountRows(accounts, "open_deals", summary).map((a) => a.id), ["c-many", "c-big", "c-risk", "c-none"]);
  assert.deepEqual(sortAccountRows(accounts, "at_risk", summary).map((a) => a.id), ["c-risk", "c-big", "c-many", "c-none"]);
  assert.deepEqual(sortAccountRows(accounts, "name", summary).map((a) => a.id), ["c-none", "c-risk", "c-big", "c-many"]);
});
