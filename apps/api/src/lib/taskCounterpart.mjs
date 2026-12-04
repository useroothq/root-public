// Who a task is with, when its writer never said (GET-1317).
//
// Next steps from a team call ("Send Jonas the documentation", "Talk to Mira tomorrow") are
// filed on the owner's own record, with no "for whom". The Inbox read that as internal and showed
// no Contact and no Account on every one of them. The name is right there in the task, so read it:
// the one contact the title names, else the one account it names. Ambiguity resolves to nothing,
// never a guess: two Miras means no Contact, which beats the wrong one.
import { namesPerson } from '@useroothq/core';

const norm = (s) => ` ${String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;

/**
 * The person or account a task's title names. Pure.
 *   people     [{ id, first_name, last_name, company_id }]  the workspace's contacts, teammates left out
 *   companies  [{ id, name }]
 * Returns { contact, company } (either may be null).
 */
export function counterpartOf(title, people = [], companies = []) {
  const text = String(title ?? '');
  if (!text.trim()) return { contact: null, company: null };
  const t = norm(text);
  // Exact first name (or full name) only. The email tier's one-letter-off match is for an address
  // book checked against one email's recipient; across a whole workspace it finds strangers.
  const hits = people.filter(p => {
    const first = norm(p.first_name).trim();
    if (first.length < 3) return false;
    const full = norm([p.first_name, p.last_name].filter(Boolean).join(' ')).trim();
    return t.includes(` ${full} `) || (t.includes(` ${first} `) && namesPerson(text, p));
  });
  // Several contacts by one first name: a full-name hit settles it; otherwise one PERSON may sit on
  // several records (a CRM import beside a call's), which still is one name and no account.
  let contact = null;
  if (hits.length === 1) contact = hits[0];
  else if (hits.length > 1) {
    const full = hits.filter(p => p.last_name && t.includes(` ${norm(`${p.first_name} ${p.last_name}`).trim()} `));
    if (full.length === 1) contact = full[0];
  }
  if (contact) return { contact, company: null };

  const cos = companies.filter(c => {
    const n = norm(c.name).trim();
    return n.length >= 3 && t.includes(` ${n} `);
  });
  return { contact: null, company: cos.length === 1 ? cos[0] : null };
}

export const fullNameOf = (p) => [p?.first_name, p?.last_name].filter(Boolean).join(' ').trim() || null;

const sameName = (a, b) => {
  const x = norm(a).trim(), y = norm(b).trim();
  return !!x && !!y && (x === y || x.split(' ')[0] === y.split(' ')[0] && (x.split(' ').length === 1 || y.split(' ').length === 1));
};

/**
 * Who a task is with (GET-1331). Pure.
 *
 * The person the title names; else the person the task is filed on, unless they are the one who owes
 * it (a step "Theo builds the reporting" filed on Theo is his own work, not someone to contact).
 * Teammates count: a co-founder or partner flagged as team is still who the task is with. Then the
 * person the title names, then the account it names. The owner never becomes the contact.
 *
 *   task       { entity_id, title, owner_name, owner_email }
 *   people     [{ id, first_name, last_name, email, company_id }]  every contact, teammates included
 */
export function taskContactOf(task, people = [], companies = []) {
  const isOwner = (p) => (!!task.owner_email && !!p.email && String(p.email).toLowerCase() === String(task.owner_email).toLowerCase())
    || (!!task.owner_name && sameName(fullNameOf(p), task.owner_name));
  // The person the task names is the most specific answer ("Send Theo the deck", filed on the call's
  // other guest); then the person it is filed on; then the account the title names.
  const others = people.filter(p => !isOwner(p));
  const named = counterpartOf(task.title, others, companies);
  if (named.contact) return { ...named, via: 'title' };
  const filed = people.find(p => p.id === task.entity_id);
  if (filed && !isOwner(filed)) return { contact: filed, company: null, via: 'filed' };
  return { ...named, via: named.company ? 'title' : null };
}
