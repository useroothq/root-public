import { ARTIFACT_UI_CSS } from './artifactStyles';
import { artifactChartRuntime } from './artifactCharts';
// Untrusted HTML is isolated in an opaque-origin iframe. No same-origin, navigation, forms,
// external resources or credentials. The host services only declared, read-only data requests.
// The app's theme (GET-1384) is set on the frame's <html data-theme> at load and sent again as a
// 'theme' message when it changes; the tile kit's colours are tokens that follow it.
export type DashboardTheme = 'light' | 'dark';
export const dashboardTheme = (t: unknown): DashboardTheme => (t === 'dark' ? 'dark' : 'light');
export function dashboardDocument(html: string, channel: string, filters: { period: string; since: string | null } = { period: 'all', since: null }, theme: DashboardTheme = 'light') {
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";
  const bootstrap = `(() => {
    const channel = ${JSON.stringify(channel)};
    let serial = 0;
    const pending = new Map();
    const send = (kind, extra = {}) => parent.postMessage({channel, kind, ...extra}, '*');
    const request = (method, args) => new Promise((resolve, reject) => {
      if (pending.size >= 8) return reject(new Error('Too many simultaneous data requests.'));
      const id = String(++serial);
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Data request timed out.')); }, 60000);
      pending.set(id, {resolve, reject, timer});
      send('request', {id, method, args});
    });
    // Download (GET-1324): what is on screen now, scripts removed, so the file opens anywhere as it looks.
    addEventListener('message', event => {
      if (event.source !== parent || event.data?.channel !== channel || event.data?.kind !== 'snapshot-request') return;
      const copy = document.documentElement.cloneNode(true);
      copy.querySelectorAll('script').forEach(s => s.remove());
      copy.querySelectorAll('[tabindex]').forEach(n => n.removeAttribute('tabindex'));
      send('snapshot', {html: ('<!doctype html>' + copy.outerHTML).slice(0, 5000000)});
    });
    // The app's theme (GET-1384): light or dark, on <html data-theme>, and an ownable:theme event for a page that draws its own colours.
    addEventListener('message', event => {
      if (event.source !== parent || event.data?.channel !== channel || event.data?.kind !== 'theme') return;
      const next = event.data.theme === 'dark' ? 'dark' : 'light';
      if (document.documentElement.dataset.theme === next) return;
      document.documentElement.dataset.theme = next;
      dispatchEvent(new CustomEvent('ownable:theme', {detail: next}));
    });
    addEventListener('message', event => {
      if (event.source !== parent || event.data?.channel !== channel || event.data?.kind !== 'response') return;
      const item = pending.get(event.data.id);
      if (!item) return;
      clearTimeout(item.timer); pending.delete(event.data.id);
      event.data.error ? item.reject(new Error(event.data.error)) : item.resolve(event.data.data);
    });
    // The chart kit (GET-1324): every artifact draws its charts the same way.
    const charts = (${artifactChartRuntime.toString()})();
    Object.defineProperty(window, 'ownable', {value: Object.freeze({
      chart: Object.freeze({ line: charts.line, bar: charts.bar, format: charts.fmt }),
      // The page's Filter (GET-1327): {period, since}. since is a YYYY-MM-DD day, or null for all time.
      filters: Object.freeze(${JSON.stringify(filters).replace(/</g, '\\u003c')}),
      theme: () => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
      schema: () => request('schema', {}),
      query: (object, options = {}) => request('query', {object, options}),
      aggregate: (object, spec = {}) => request('aggregate', {object, spec}),
    }), writable: false, configurable: false});
    const resize = () => send('resize', {height: Math.ceil(document.body?.getBoundingClientRect().height ?? 680)});
    addEventListener('DOMContentLoaded', () => {
      new ResizeObserver(resize).observe(document.body);
      resize();
    });
    addEventListener('error', event => send('error', {message: String(event.message).slice(0,500)}));
    addEventListener('unhandledrejection', event => send('error', {message: String(event.reason?.message ?? event.reason).slice(0,500)}));
  })();`;
  const inner = `<!doctype html><html data-theme="${dashboardTheme(theme)}"><head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;font-family:Inter,system-ui,sans-serif}*{box-sizing:border-box}${ARTIFACT_UI_CSS}</style><script>${bootstrap}</script></head><body>${html}</body></html>`;
  // A trusted outer frame forbids network navigations by the generated frame.
  // CSP inside untrusted HTML alone does not stop location.href from leaking data.
  const encoded = JSON.stringify(inner).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style></head><body><script>
    const channel = ${JSON.stringify(channel)};
    let initialized = false;
    addEventListener('message', event => {
      if (event.source !== parent || event.data?.channel !== channel || event.data?.kind !== 'initialize' || initialized) return;
      initialized = true;
      const child = document.createElement('iframe');
      child.title = 'Dashboard content';
      child.sandbox = 'allow-scripts';
      child.referrerPolicy = 'no-referrer';
      child.srcdoc = ${encoded};
      addEventListener('message', event => {
        if (event.data?.channel !== channel) return;
        if (event.source === child.contentWindow && ['request','error','resize','snapshot'].includes(event.data.kind)) parent.postMessage(event.data, '*');
        else if (event.source === parent && ['response','snapshot-request','theme'].includes(event.data.kind)) child.contentWindow?.postMessage(event.data, '*');
      });
      document.body.appendChild(child);

    });
  </script></body></html>`;
}

// The bridge's data requests live in dashboardData.ts (no imports, so node --test reads it).
export { dashboardDataRequest, type DashboardDataRequest } from './dashboardData';
