// The artifact tile kit (GET-1324). Every colour is a token (GET-1384): light by default, dark under
// <html data-theme="dark">, which the dashboard frame sets from the app's theme and updates on change.
// A saved dashboard that uses the kit's classes follows the theme with no change to its HTML.
export const ARTIFACT_UI_CSS = `
:root{color-scheme:light;--o-bg:#fff;--o-tile:#fff;--o-fg:#292826;--o-strong:#1f1e1c;--o-text:#37352f;--o-muted:#78746d;--o-faint:#8c8881;--o-tab:#6c6861;--o-border:#ebeae7;--o-border-soft:#f0efec;--o-head:#fafaf9;--o-hover:#f7f6f3;--o-active:#f2f1ee;--o-active-ring:#e5e3df;--o-focus:#8b8780;--o-up:#3a8150;--o-down:#c94a40;--o-dot:#d3d0ca;--o-hit:rgba(40,38,34,.035);--o-axis:#8c8881;--o-grid:#efeeeb;--o-c1:#5b9cf0;--o-c2:#bfd6f6;--o-c3:#dde88a;--o-c4:#8fd3a5;--o-c5:#c9b6f2;--o-c6:#f2b8a2}
:root[data-theme=dark]{color-scheme:dark;--o-bg:#151514;--o-tile:#1b1b1a;--o-fg:#e4e3df;--o-strong:#f2f1ed;--o-text:#dcdad5;--o-muted:#a19f98;--o-faint:#8f8c85;--o-tab:#a8a59e;--o-border:#34342f;--o-border-soft:#262624;--o-head:#1f1f1d;--o-hover:#222220;--o-active:#272725;--o-active-ring:#353531;--o-focus:#8f8c85;--o-up:#6cc48a;--o-down:#ef8077;--o-dot:#55534e;--o-hit:rgba(255,255,250,.05);--o-axis:#8f8c85;--o-grid:#2e2e2b;--o-c1:#6aa8f5;--o-c2:#a6c6f2;--o-c3:#cfdc6f;--o-c4:#74c592;--o-c5:#b39ef0;--o-c6:#ee9f86}
html,body{background:var(--o-bg);color:var(--o-fg)}
.ownable-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;border-bottom:1px solid var(--o-border);padding:10px 16px;background:var(--o-tile)}
.ownable-tabs{display:flex;flex-wrap:wrap;gap:2px}
.ownable-tab{display:inline-flex;height:28px;align-items:center;gap:7px;white-space:nowrap;border:0;border-radius:7px;padding:0 10px;background:transparent;color:var(--o-tab);font:500 12.5px system-ui,sans-serif;cursor:pointer}
.ownable-tab{transition:background-color .15s,color .15s}.ownable-tab:focus-visible{outline:2px solid var(--o-focus);outline-offset:2px}.ownable-tab:hover{background:var(--o-hover);color:var(--o-strong)}
.ownable-tab[aria-selected=true]{background:var(--o-active);color:var(--o-strong);box-shadow:inset 0 0 0 1px var(--o-active-ring)}
.ownable-table-wrap{width:100%;overflow-x:auto}
.ownable-table{width:100%;border-collapse:collapse;font:13px system-ui,sans-serif;color:var(--o-text)}
.ownable-table th{height:34px;padding:0 12px;border-top:0;border-bottom:1px solid var(--o-border);border-right:1px solid var(--o-border);background:var(--o-tile);color:var(--o-faint);font-size:11.5px;font-weight:400;white-space:nowrap;text-align:right}
.ownable-table td{height:42px;padding:0 12px;border-bottom:1px solid var(--o-border);border-right:1px solid var(--o-border);color:var(--o-text);white-space:nowrap;font-size:13px;font-variant-numeric:tabular-nums;text-align:right}
.ownable-table :is(th,td):first-child{text-align:left;padding-left:20px}
.ownable-table td:first-child{font-weight:500}
.ownable-table :is(th,td):last-child{border-right:0}
.ownable-table tbody tr{transition:background-color .15s}.ownable-table tbody tr:hover{background:var(--o-hover)}
.ownable-col-label{display:inline-flex;align-items:center;gap:6px}
.ownable-col-label svg{width:14px;height:14px;opacity:.7;stroke-width:1.75;vertical-align:middle;flex-shrink:0}

body{padding:16px 16px 24px;-webkit-font-smoothing:antialiased}
.ownable-headline{margin:4px 0 16px;font:500 19px/1.35 Inter,system-ui,sans-serif;letter-spacing:-.011em;color:var(--o-strong)}
.ownable-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:12px}
.ownable-tile{min-width:0;border:1px solid var(--o-border);border-radius:8px;background:var(--o-tile);padding:14px 16px 16px;display:flex;flex-direction:column}
.ownable-span-2{grid-column:span 2}.ownable-span-3{grid-column:span 3}.ownable-span-4{grid-column:1/-1}
.ownable-tile-title{margin:0 0 12px;display:flex;align-items:center;gap:8px;font:400 13px/1.3 Inter,system-ui,sans-serif;color:var(--o-text)}
.ownable-tile-title::before{content:"";width:6px;height:10px;flex-shrink:0;background:radial-gradient(circle,var(--o-dot) .9px,transparent 1.2px) 0 0/3px 3.4px}
.ownable-stat{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:104px;text-align:center}
.ownable-stat-value{font:500 24px/1.15 Inter,system-ui,sans-serif;letter-spacing:-.015em;color:var(--o-strong);font-variant-numeric:tabular-nums}
.ownable-stat-sub{margin-top:6px;font:400 12.5px Inter,system-ui,sans-serif;color:var(--o-muted)}
.ownable-stat-sub.ownable-down{color:var(--o-down)}.ownable-stat-sub.ownable-up{color:var(--o-up)}
.ownable-tile .ownable-stat.ownable-left{align-items:flex-start;text-align:left;min-height:0;padding-top:8px}
.ownable-chart{display:block;max-width:100%;overflow:visible;font-family:Inter,system-ui,sans-serif}
.ownable-chart .ownable-hit{fill:transparent;outline:none;cursor:default}
.ownable-chart .ownable-hit:hover,.ownable-chart .ownable-hit:focus-visible{fill:var(--o-hit)}
.ownable-legend{display:flex;flex-wrap:wrap;gap:14px;margin-top:10px;font:400 11.5px Inter,system-ui,sans-serif;color:var(--o-muted)}
.ownable-legend span{display:inline-flex;align-items:center;gap:6px}.ownable-legend i{width:8px;height:8px;border-radius:2px;display:inline-block}
.ownable-tile .ownable-table-wrap{border:1px solid var(--o-border-soft);border-radius:6px}
.ownable-tile .ownable-table th{text-align:left;height:32px;background:var(--o-head);color:var(--o-faint);font-size:11.5px;border-right:0}
.ownable-tile .ownable-table td{text-align:left;height:40px;font-weight:400;color:var(--o-text);border-right:0}
.ownable-tile .ownable-table tr:last-child td{border-bottom:0}
@media (max-width:760px){.ownable-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.ownable-span-3,.ownable-span-4{grid-column:1/-1}}
@media (max-width:480px){.ownable-grid{grid-template-columns:1fr}.ownable-span-2{grid-column:auto}}
`;
