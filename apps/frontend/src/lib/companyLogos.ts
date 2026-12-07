// Company logos by domain (GET-1814). Most surfaces draw a company from its domain alone, so the
// app reads the workspace's logos once (CompanyLogosLoader) and every company avatar looks its
// domain up here: the company's own logo first, then the website's favicon, then the initial.
// A plain store rather than a context, so an avatar drawn outside the providers still renders.
import { useSyncExternalStore } from "react";

let logos: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

/** The bare host a logo is keyed by: no scheme, no www, no path, lower case. */
export function logoKey(domain: string): string {
  return domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
}

/** Replace the map with what the API returned ({ domain: https logo link }). */
export function setCompanyLogos(next: Record<string, string> | null | undefined): void {
  const map = new Map<string, string>();
  for (const [d, url] of Object.entries(next ?? {})) {
    if (typeof url === "string" && url.startsWith("https://")) map.set(logoKey(d), url);
  }
  logos = map;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const snapshot = () => logos;

/** The company's own logo for this domain, or null. */
export function useCompanyLogo(domain: string | null | undefined): string | null {
  const map = useSyncExternalStore(subscribe, snapshot, snapshot);
  return domain ? map.get(logoKey(domain)) ?? null : null;
}
