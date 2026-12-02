/**
 * The app's public URL, for links written into Linear issues (Pulse points, GET-1299) and other
 * outbound messages. The Insights topic "Send to Linear" (GET-825) that lived here was retired with
 * the Insights board (GET-1482).
 */

export const appUrl = () => (process.env.APP_URL || (process.env.APP_DOMAIN ? `https://${process.env.APP_DOMAIN}` : 'https://app.useroothq.com')).replace(/\/+$/, '');
