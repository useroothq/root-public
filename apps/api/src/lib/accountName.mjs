// An account's name when all we have is its domain (GET-1174). Most accounts are made from an email
// address or a meeting invite, so they arrive with a domain and no name, and every list then showed
// "—" or the domain twice. The name is the domain's own label, made readable: brightwakeai.com →
// "Brightwake AI", rev-box.com → "Rev Box". It is a guess, written as an observation from the
// domain, so enrichment, the CRM or a person typing a name always wins over it.

import { SERVICE_SUBDOMAINS } from '@useroothq/core';

// Second-level suffixes, where the name is one label further left (fernpointcap.co.uk).
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'ltd', 'plc', 'edu']);
// Email providers: an address there says nothing about where someone works.
const PROVIDERS = new Set([
  'gmail', 'googlemail', 'outlook', 'hotmail', 'live', 'msn', 'yahoo', 'ymail', 'icloud', 'me', 'mac', 'aol', 'proton', 'protonmail',
  'gmx', 'web', 't-online', 'freenet', 'mail', 'yandex', 'zoho', 'fastmail', 'hey', 'pm',
]);
const SUFFIXES = [['ai', 'AI'], ['hq', 'HQ']];

/** "Brightwake AI" from brightwakeai.com, or null when the domain names no company. Pure. */
export function nameFromDomain(domain) {
  const host = String(domain ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].replace(/^www\./, '');
  const labels = host.split('.').filter(Boolean);
  if (labels.length < 2) return null;
  let i = labels.length - 2;
  if (labels.length >= 3 && SECOND_LEVEL.has(labels[i]) && labels[labels.length - 1].length === 2) i--;
  // A subdomain that is someone else (acme.bench.useroothq.com) does not take its parent's name
  // (GET-1752): every bench company read as "Root HQ". No guess, so the domain shows instead. Mail
  // and calendar hosts (calendar.luma-mail.com) are the parent's own.
  if (labels.slice(0, i).some((l) => !SERVICE_SUBDOMAINS.has(l))) return null;
  const raw = labels[i];
  if (!raw || PROVIDERS.has(raw)) return null;
  // trysignalbase.com is Signalbase: a "try", "get", "use" or "join" in front is not the name.
  const label = raw.replace(/^(try|get|use|join)(?=[a-z0-9]{4,})/, '');
  const words = label.split('-').filter(Boolean).map((w) => {
    for (const [end, shown] of SUFFIXES) {
      if (w === end) return [shown];
      if (w.length > end.length + 3 && w.endsWith(end)) return [w.slice(0, -end.length), shown];
    }
    return [w];
  }).flat();
  return words.map(w => (/^[A-Z]+$/.test(w) ? w : w[0].toUpperCase() + w.slice(1))).join(' ') || null;
}
