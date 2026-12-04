// Preview of the Slack layouts automation output posts in (GET-858): every template rendered from
// a sample of the JSON the AI step writes, with the blocks JSON and a link that opens it in Slack's
// Block Kit Builder (the renderer is the API's slackBlocks.mjs).
//
//   GET /preview/slack-blocks         the page
//   GET /preview/slack-blocks.json    { <format>: { content, message: { blocks, text } } }
import { TEMPLATE_NAMES, renderSlackMessage } from "../../api/src/cloud/lib/slackBlocks.mjs";

const RUN = "33333333-3333-4333-8333-333333333333";
const META = { runId: RUN, stepId: "post", accountId: "acc-northwind", appUrl: "http://localhost:8080" };

export const SAMPLES = {
  report: {
    title: "Daily usage by account", period: "13 Oct 2026 vs 12 Oct", source: "HubSpot · Account usage",
    summary: "*142 reports* across 18 accounts, up 8% (+11) on the day. Northwind led with 31; two accounts went to zero.",
    sections: [{ heading: "Biggest moves", body: "• Northwind 31 (+9)\n• Globex 4 (-6)\n• Initech 12 (+4)" }],
    table: { columns: ["Account", "Reports", "Change"], rows: [["Northwind", "31", "+9"], ["Initech", "12", "+4"], ["Globex", "4", "-6"], ["Umbrella", "0", "-3"]] },
    flags: [{ level: "red", text: "Umbrella and Hooli went to zero" }, { level: "green", text: "Northwind had its best day this month" }],
  },
  approval: {
    title: "Send the renewal offer to Northwind",
    fields: [{ label: "Who", value: "Dana Reyes, CFO" }, { label: "What", value: "Renewal email, 12-month offer" }, { label: "When", value: "Today, after approval" }],
    body: "The draft offers the 12-month plan at last year's price with the onboarding credit. It goes out from your Gmail once approved.",
  },
  alert: {
    title: "Northwind usage dropped 40% this week", severity: "critical", account: "Northwind",
    what_happened: "Weekly reports fell from 210 to 126, the lowest in six months.",
    impact: "Renewal is in 34 days; the champion has not replied since 2 Oct.",
    suggested_action: "Call the champion this week and offer a usage review.",
  },
  handoff: {
    account: "Northwind", owner: "Sam Patel", deal: "Platform, annual", value: "$48,000 ARR", close_date: "12 Oct 2026", champion: "Dana Reyes, Head of Operations",
    why_they_bought: "Weekly reporting took two days per team; the pilot cut it to minutes.",
    promised: "• Onboarding call in week one\n• CRM sync live before the first monthly review",
    risks: "• The IT lead was not on the final calls and may slow SSO",
    next_steps: "• Kickoff on Thursday\n• SSO setup with IT next week",
  },
  notification: { text: "*Northwind* booked a demo for Thursday at 15:00.", context: "From Gmail · 2 minutes ago" },
  digest: {
    title: "Accounts that changed this week", intro: "Week 41 · 6 accounts",
    groups: [
      { heading: "At risk", items: [{ name: "Northwind", status: "Usage down 40%, renewal in 34 days" }, { name: "Globex", status: "Champion left the company" }] },
      { heading: "Expanding", items: [{ name: "Initech", status: "Asked for 20 more seats", url: "http://localhost:8080/accounts/acc-initech", button: "Open" }, { name: "Umbrella", status: "Second team started a pilot" }] },
    ],
  },
  plain: { text: "*Daily usage*: 142 reports, up 8% on the day.\n• Northwind 31 (+9)\n• Globex 4 (-6)" },
};

export function previewMessages() {
  return Object.fromEntries(TEMPLATE_NAMES.map(f => [f, { content: SAMPLES[f], message: renderSlackMessage(f, SAMPLES[f], { ...META, text: SAMPLES[f].text ?? "" }) }]));
}

const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function page() {
  const all = previewMessages();
  const cards = Object.entries(all).map(([f, { content, message }]) => {
    const builder = `https://app.slack.com/block-kit-builder/#${encodeURIComponent(JSON.stringify({ blocks: message.blocks }))}`;
    return `<section id="${f}">
  <header><h2>${esc(f)}</h2><span>${message.blocks.length} blocks</span>${message.blocks.length ? `<a href="${esc(builder)}" target="_blank" rel="noreferrer">Open in Block Kit Builder</a>` : ""}</header>
  <p class="fallback"><b>Fallback text</b> ${esc(message.text)}</p>
  <div class="cols"><div><h3>What the AI writes</h3><pre>${esc(JSON.stringify(content, null, 2))}</pre></div>
  <div><h3>Blocks posted to Slack</h3><pre>${esc(JSON.stringify(message.blocks.length ? { blocks: message.blocks, text: message.text } : { text: message.text }, null, 2))}</pre></div></div>
</section>`;
  }).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Slack layouts</title>
<style>
:root{--bg:#fafaf9;--card:#fff;--ink:#1c1917;--muted:#78716c;--line:#e7e5e4;--code:#f5f5f4;--link:#1d4ed8}
@media (prefers-color-scheme:dark){:root{--bg:#0c0a09;--card:#1c1917;--ink:#f5f5f4;--muted:#a8a29e;--line:#292524;--code:#0c0a09;--link:#93c5fd}}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px 16px}
h1{font-size:20px;margin:0 0 4px}nav{margin:12px 0 20px;display:flex;flex-wrap:wrap;gap:8px}
nav a,section header a{color:var(--link)}
section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:16px}
section header{display:flex;gap:12px;align-items:baseline;flex-wrap:wrap}h2{font-size:16px;margin:0;text-transform:capitalize}
section header span,.fallback,p.lead{color:var(--muted)}h3{font-size:12px;color:var(--muted);margin:8px 0 4px;font-weight:600}
.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);gap:12px}@media (max-width:760px){.cols{grid-template-columns:1fr}}
pre{background:var(--code);border:1px solid var(--line);border-radius:8px;padding:10px;overflow:auto;max-height:480px;font-size:12px;margin:0}
</style></head><body><main>
<h1>Slack layouts for automations</h1>
<p class="lead">Each layout as the Slack step posts it: the JSON the AI step writes, and the Block Kit blocks the poster renders from it (cloud/lib/slackBlocks.mjs). Approval buttons carry <code>revbox_approve:&lt;runId&gt;:&lt;stepId&gt;</code>. Raw JSON: <a href="/preview/slack-blocks.json">/preview/slack-blocks.json</a>.</p>
<nav>${Object.keys(all).map(f => `<a href="#${f}">${f}</a>`).join("")}</nav>
${cards}
</main></body></html>`;
}

/** The preview server's hook: true when it answered. */
export async function handleSlackBlocksPreview(req, res, url) {
  if (req.method !== "GET") return false;
  if (url.pathname === "/preview/slack-blocks.json") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(previewMessages(), null, 2));
    return true;
  }
  if (url.pathname === "/preview/slack-blocks") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(page());
    return true;
  }
  return false;
}
