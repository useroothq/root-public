// "Personal addresses" (GET-1346): what happens to people who write from gmail.com, outlook.com and
// the like. private: only you see them, until they turn out to be business. share: your team sees
// them too. skip: they're left out. 'track', the old value, filed them privately: it reads as private.

export const PERSONAL_ADDRESSES = ['private', 'share', 'skip'];

/** A stored value → one of PERSONAL_ADDRESSES. Pure. */
export function personalAddressesOf(value) {
  return value === 'share' || value === 'skip' ? value : 'private';
}
