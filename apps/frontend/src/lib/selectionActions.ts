// Take back or delete a selection in Company Brain (GET-1233). Who may: the server decides
// (POST /api/companies/share, POST /api/{companies,contacts}/bulk-delete) and answers per id; these
// helpers only grey the buttons out ahead of it and count what came back.

export type RowOwners = (id: string) => string[];

/**
 * May this person take back / delete every selected row? An owner or admin may do anything. Anyone
 * else: each row must be theirs. Take back also allows a row nobody owns (the server does);
 * delete does not (a record nobody owns is the company's, so only an admin deletes it).
 */
export function canActOn(ids: string[], ownersOf: RowOwners, me: string | null | undefined, isAdmin: boolean, action: "takeBack" | "delete"): boolean {
  if (!ids.length) return false;
  if (isAdmin) return true;
  if (!me) return false;
  return ids.every((id) => {
    const owners = ownersOf(id).filter(Boolean);
    if (!owners.length) return action === "takeBack";
    return owners.includes(me);
  });
}

export type ActionResult = { id: string; ok?: boolean; error?: string };

/** What came back, counted: done, not yours, gone (not found or a bad id). */
export function countResults(results: ActionResult[] = []) {
  let done = 0, notYours = 0, missing = 0;
  for (const r of results) {
    if (r.ok) done++;
    else if (r.error === "not_yours") notYours++;
    else missing++;
  }
  return { done, notYours, missing };
}
