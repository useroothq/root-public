// Who can open a document (GET-1182), worked out in the browser the way the API does it (core
// contextFileReaders), so the Permissions picker shows who a choice reaches before it's saved.
// No imports: node --test runs it as is.

/** A workspace member as Documents shows them: name, photo, and what decides their access. */
export type DocPerson = { id: string; name: string; avatar?: string | null; admin?: boolean; teams?: string[] };
type Visibility = "boxes" | "workspace" | "operators" | "people";

/** Who can open a file, as the API decides it (core contextFileReaders), creator first. Pure. */
export function readersOf(file: { visibility: Visibility; created_by: string | null; shared_user_ids?: string[]; shared_roles?: string[] }, members: DocPerson[]): DocPerson[] {
  const roles = file.shared_roles ?? [];
  const named = (m: DocPerson) => (file.shared_user_ids ?? []).includes(m.id) || roles.some(r => (m.teams ?? []).includes(r)) || (roles.length > 0 && (m.teams ?? []).includes('ambassador'));
  const can = (m: DocPerson) => file.visibility === 'workspace' ? true
    : file.visibility === 'operators' ? !!m.admin
    : file.visibility === 'people' ? !!m.admin || m.id === file.created_by || named(m)
    : m.id === file.created_by;
  const out = members.filter(can);
  return [...out.filter(m => m.id === file.created_by), ...out.filter(m => m.id !== file.created_by)];
}
