// Where a call was held, read off its join link (GET-1123). We keep the name, not the link: a Zoom
// link can carry the room's passcode.

const PLACES = [
  ['google_meet', /(^|\.)meet\.google\.com$/],
  ['zoom', /(^|\.)zoom\.(us|com)$/],
  ['teams', /(^|\.)teams\.(microsoft|live)\.com$/],
  ['webex', /(^|\.)webex\.com$/],
];

/** 'https://acme.zoom.us/j/1' → 'zoom'. Null for a link we don't know. */
export function meetingPlace(url) {
  let host = '';
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch { return null; }
  return PLACES.find(([, re]) => re.test(host))?.[0] ?? null;
}
