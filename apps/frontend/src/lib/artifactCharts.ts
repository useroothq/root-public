// The charts every artifact draws with (GET-1324): window.ownable.chart.line / .bar inside the
// sandboxed frame. One self-contained function, so the frame gets it as source text
// (`(${artifactChartRuntime})()`) and node --test calls it directly. No imports, no outer names:
// everything it uses is declared inside it.
//
// The look follows the minimal tile reference: thin grid lines, small grey axis labels, a soft area
// under a line, rounded-free stacked bars, the legend under the chart, values on hover and focus.

export interface ChartSeries { name: string; values: (number | null)[] }
export interface ChartSpec {
  labels: string[];
  series: ChartSeries[];
  format?: "money" | "percent" | "number";
  /** Line only: shade the area under the first series. Default true for one series. */
  area?: boolean;
  /** Bar only: stack the series. Default true when there is more than one. */
  stacked?: boolean;
  colors?: string[];
}

export function artifactChartRuntime() {
  // Colours are the frame's theme tokens (artifactStyles.ts, GET-1384), so a chart follows light and
  // dark mode, and switches with it, without a redraw. Painted through style: SVG attributes take no var().
  const PALETTE = ["#5b9cf0", "#bfd6f6", "#dde88a", "#8fd3a5", "#c9b6f2", "#f2b8a2"].map((c, i) => `var(--o-c${i + 1},${c})`);
  const AXIS = "var(--o-axis,#9b978f)", GRID = "var(--o-grid,#efeeeb)";
  const paint = (prop: string, c: string) => `style="${prop}:${String(c).replace(/["<>;]/g, "")}"`;
  // Gradient ids are document-wide: two charts on one page must never share one.
  let uid = 0;
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" } as Record<string, string>)[c]);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

  function short(n: number) {
    const a = Math.abs(n);
    const trim = (x: number) => (Math.round(x * 100) / 100).toString();
    if (a >= 1e9) return trim(n / 1e9) + "B";
    if (a >= 1e6) return trim(n / 1e6) + "M";
    if (a >= 1e3) return trim(n / 1e3) + "K";
    return trim(n);
  }
  function fmt(v: number | null, format?: string) {
    if (v == null) return "—";
    if (format === "money") return (v < 0 ? "-$" : "$") + short(Math.abs(v));
    if (format === "percent") return (Math.round(v * 10) / 10) + "%";
    return short(v);
  }
  /** Round axis ticks around [lo, hi]. fromZero keeps 0 in range (bars). */
  function ticks(lo: number, hi: number, fromZero: boolean, whole = false) {
    if (fromZero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
    if (lo === hi) { hi = lo + (Math.abs(lo) || 1); if (!fromZero) lo = lo - (Math.abs(lo) * 0.1 || 1); }
    const raw = (hi - lo) / 5;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    let step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
    // Counts never get a 0.2 tick: whole data, whole steps.
    if (whole) step = Math.max(1, Math.ceil(step));
    const start = Math.floor(lo / step) * step, end = Math.ceil(hi / step) * step;
    const out: number[] = [];
    for (let t = start; t <= end + step / 2; t += step) out.push(Math.round(t / step) * step);
    return out;
  }
  function frame(spec: ChartSpec, w: number, h: number, values: number[], fromZero: boolean) {
    const ts = ticks(values.length ? Math.min(...values) : 0, values.length ? Math.max(...values) : 1, fromZero, values.every((v) => Number.isInteger(v)) && spec.format !== "money");
    const lo = ts[0], hi = ts[ts.length - 1];
    const left = 12 + Math.max(...ts.map((t) => fmt(t, spec.format).length)) * 6.2, right = 8, top = 8, bottom = 26;
    const pw = Math.max(10, w - left - right), ph = Math.max(10, h - top - bottom);
    const y = (v: number) => top + ph - ((v - lo) / (hi - lo || 1)) * ph;
    const grid = ts.map((t) => `<line x1="${left}" x2="${left + pw}" y1="${y(t)}" y2="${y(t)}" ${paint("stroke", GRID)}/>`
      + `<text x="${left - 10}" y="${y(t) + 4}" text-anchor="end" ${paint("fill", AXIS)} font-size="10.5">${esc(fmt(t, spec.format))}</text>`).join("");
    return { left, top, pw, ph, y, grid, base: y(fromZero ? 0 : lo) };
  }
  /** Show every label when they fit, else about seven evenly spaced. */
  function labelEvery(n: number, pw: number) { return Math.max(1, Math.ceil(n / Math.max(2, Math.min(n, Math.floor(pw / 64))))); }
  function legend(spec: ChartSpec, colors: string[]) {
    if (spec.series.length < 2) return "";
    return `<div class="ownable-legend">${spec.series.map((s, i) => `<span><i ${paint("background", colors[i % colors.length])}></i>${esc(s.name)}</span>`).join("")}</div>`;
  }
  function tip(spec: ChartSpec, i: number) {
    return [spec.labels[i], ...spec.series.map((s) => `${s.name}: ${fmt(num(s.values[i]), spec.format)}`)].join("\n");
  }

  function lineSvg(spec: ChartSpec, w: number, h: number) {
    const colors = spec.colors?.length ? spec.colors : PALETTE;
    const all = spec.series.flatMap((s) => s.values.map(num).filter((v): v is number => v != null));
    const f = frame(spec, w, h, all, false);
    const n = spec.labels.length;
    const x = (i: number) => f.left + (n <= 1 ? f.pw / 2 : (i / (n - 1)) * f.pw);
    const area = spec.area ?? spec.series.length === 1;
    let body = "";
    spec.series.forEach((s, si) => {
      const c = colors[si % colors.length];
      const pts = s.values.map((v, i) => [i, num(v)] as const).filter(([, v]) => v != null) as [number, number][];
      if (!pts.length) return;
      const d = pts.map(([i, v], k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${f.y(v).toFixed(1)}`).join("");
      if (area && si === 0) {
        const gid = `og${++uid}`;
        body += `<defs><linearGradient id="${gid}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" ${paint("stop-color", c)} stop-opacity=".28"/><stop offset="1" ${paint("stop-color", c)} stop-opacity="0"/></linearGradient></defs>`;
        body += `<path d="${d}L${x(pts[pts.length - 1][0]).toFixed(1)},${f.base}L${x(pts[0][0]).toFixed(1)},${f.base}Z" fill="url(#${gid})"/>`;
      }
      body += `<path d="${d}" fill="none" ${paint("stroke", c)} stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    });
    const every = labelEvery(n, f.pw);
    const xl = spec.labels.map((l, i) => (i % every && i !== n - 1 ? "" : `<text x="${x(i)}" y="${f.top + f.ph + 18}" text-anchor="middle" ${paint("fill", AXIS)} font-size="10.5">${esc(l)}</text>`)).join("");
    const slot = n <= 1 ? f.pw : f.pw / (n - 1);
    const hits = spec.labels.map((_, i) => `<rect class="ownable-hit" tabindex="0" x="${(x(i) - slot / 2).toFixed(1)}" y="${f.top}" width="${slot.toFixed(1)}" height="${f.ph}"><title>${esc(tip(spec, i))}</title></rect>`).join("");
    return `<svg class="ownable-chart" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">${f.grid}${body}${xl}${hits}</svg>` + legend(spec, colors);
  }

  function barSvg(spec: ChartSpec, w: number, h: number) {
    const colors = spec.colors?.length ? spec.colors : PALETTE;
    const stacked = spec.stacked ?? spec.series.length > 1;
    const n = spec.labels.length;
    const totals = spec.labels.map((_, i) => spec.series.reduce((a, s) => a + (num(s.values[i]) ?? 0), 0));
    const all = stacked ? totals : spec.series.flatMap((s) => s.values.map(num).filter((v): v is number => v != null));
    const f = frame(spec, w, h, all, true);
    const slot = f.pw / Math.max(1, n);
    const groupW = Math.min(36, slot * 0.56);
    const per = stacked ? groupW : groupW / Math.max(1, spec.series.length);
    let body = "";
    for (let i = 0; i < n; i++) {
      const x0 = f.left + slot * i + (slot - groupW) / 2;
      let acc = 0;
      spec.series.forEach((s, si) => {
        const v = num(s.values[i]) ?? 0;
        const from = stacked ? acc : 0, to = from + v;
        acc = to;
        const yTop = f.y(Math.max(from, to)), yBot = f.y(Math.min(from, to));
        const bx = stacked ? x0 : x0 + per * si;
        if (yBot - yTop > 0.2) body += `<rect x="${bx.toFixed(1)}" y="${yTop.toFixed(1)}" width="${(per - (stacked ? 0 : 2)).toFixed(1)}" height="${(yBot - yTop).toFixed(1)}" ${paint("fill", colors[si % colors.length])}/>`;
      });
    }
    const every = labelEvery(n, f.pw);
    const xl = spec.labels.map((l, i) => (i % every ? "" : `<text x="${(f.left + slot * i + slot / 2).toFixed(1)}" y="${f.top + f.ph + 18}" text-anchor="middle" ${paint("fill", AXIS)} font-size="10.5">${esc(l)}</text>`)).join("");
    const hits = spec.labels.map((_, i) => `<rect class="ownable-hit" tabindex="0" x="${(f.left + slot * i).toFixed(1)}" y="${f.top}" width="${slot.toFixed(1)}" height="${f.ph}"><title>${esc(tip(spec, i))}</title></rect>`).join("");
    return `<svg class="ownable-chart" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">${f.grid}${body}${xl}${hits}</svg>` + legend(spec, colors);
  }

  /** Draw into an element and redraw when it changes width. Browser only. */
  function mount(draw: (s: ChartSpec, w: number, h: number) => string) {
    return (el: HTMLElement, spec: ChartSpec) => {
      if (!el || !spec || !Array.isArray(spec.labels) || !Array.isArray(spec.series)) throw new Error("ownable.chart needs an element and {labels, series}");
      const h = Number((el as HTMLElement).dataset?.height) || 240;
      const render = () => { el.innerHTML = draw(spec, Math.max(160, Math.floor(el.clientWidth || 600)), h); };
      render();
      if (typeof ResizeObserver !== "undefined") {
        let last = el.clientWidth;
        new ResizeObserver(() => { if (el.clientWidth !== last) { last = el.clientWidth; render(); } }).observe(el);
      }
    };
  }

  return { line: mount(lineSvg), bar: mount(barSvg), lineSvg, barSvg, fmt, ticks };
}
