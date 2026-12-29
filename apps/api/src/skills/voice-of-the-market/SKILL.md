---
name: voice-of-the-market
description: Produce a recurring Founder / Monthly Intelligence Report ("Voice of the Market") from what Root has already extracted across calls, emails, and the GTM Brain. Compares against the previous report in brain/reports/ so the operator sees what shifted since the last period, ranks recurring pains and product feedback by independent companies, captures verbatim buyer language, surfaces relationship opportunities and open commitments, and saves the new dated report into brain/reports/. Use for "voice of the market", "monthly intelligence report", "weekly intelligence report", "founder intelligence brief", "what are we hearing from the market", "summarize market feedback since last report", or "run the intelligence report".
summary: Diffs what changed since the last report in brain/reports/ and produces an evidence-backed market intelligence report.
category: Intelligence
allowed-tools: [brain, search, conversations, find, brief, metrics]
---

# Voice of the Market (Intelligence Report)

Root already reads every synced call and email and extracts dated facts, pain points, objections, competitors, buying signals, product feedback, promises/commitments, and themes into the Context Graph — and rolls cross-account patterns into the GTM Brain. Never re-read all conversations from scratch.

## Procedure

1. **Find the previous report date.**
   - Read the GTM Brain (`brain { action: "read" }`) and check `brain/reports/` for the latest `*-intelligence-report.md` file.
   - Read its `period_end` date so you know the exact start of the new window (default to the last 30 days if no previous report exists).

2. **Read the pre-grouped Brain folders first.**
   - Inspect `brain/pain-points/`, `brain/objections/`, `brain/competitors/`, `brain/product-feedback/`, and `brain/customer-language/`.
   - Optionally trigger `brain { action: "learn" }` if new conversations landed since the last daily learning loop.

3. **Verify independent-company counts & surface relationship opportunities.**
   - Count **independent companies** (never inflate a pattern from repeated calls with the same person).
   - Check recent high-engagement contacts and open commitments/promises via `search` / `brief` to identify potential early adopters, partners, warm intros, and missed follow-ups.

4. **Produce the report (concise, evidence-backed, no em dashes):**
   - **What changed since `<previous report date>`** (new patterns, rising objections, shifts)
   - **Top recurring problems** (ranked by independent companies, with dates & sources)
   - **Exact buyer language** (verbatim quotes for website / AEO copy)
   - **Objections, competitors & product feedback** (linked to Brain files)
   - **Relationship opportunities & open commitments** (early adopters, partners, intros, overdue follow-ups)
   - **Recommended next actions** (including any suggested GTM Brain diffs via `brain { action: "propose" }`)

5. **Save the report into the Brain.**
   - Propose saving the report at `brain/reports/YYYY-MM-DD-intelligence-report.md` with `kind: intelligence`, `period_start`, and `period_end` so the next monthly/weekly run knows the exact cutoff date.
