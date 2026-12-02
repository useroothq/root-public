// One of OUR people, with their photo (GET-792). Owner chips and deal owners arrive as names only,
// and drew initials ("AS", "B") for teammates whose photo is on their seat. This looks the name up
// in the workspace's members (one cached read per workspace) and shows the photo when it finds
// one, by full name first, then by a unique first name; anything else gets a character (GET-1206).
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { fetchMembers, type Member } from "@/components/tasks/NewTaskDialog";
import { UserAvatar } from "@/components/ui/character-avatar";

export function useWorkspaceMembers(): Member[] {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const wsId = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  const q = useQuery({
    queryKey: ["workspace-members", wsId],
    queryFn: () => fetchMembers(token, wsId),
    enabled: !!token && !!wsId,
    staleTime: 10 * 60_000,
  });
  return q.data ?? [];
}

/** The member a name means: the full name, else a first name only one member has. */
export function memberByName(members: Member[], name: string | null | undefined): Member | null {
  const n = String(name ?? "").trim().toLowerCase();
  if (!n) return null;
  const full = members.find(m => m.name.trim().toLowerCase() === n);
  if (full) return full;
  const first = n.split(/\s+/)[0];
  const byFirst = members.filter(m => m.name.trim().toLowerCase().split(/\s+/)[0] === first);
  return byFirst.length === 1 ? byFirst[0] : null;
}

/**
 * A teammate's face: their photo, else their character (GET-1206). The character is seeded by their
 * user id, so pass `id` when you have it; with a name only, the member lookup finds the id, and a
 * name no member has seeds the character itself. `src` is the stored picture when the caller has it.
 */
export function MemberAvatar({ name, id, src, size = 18, className }: {
  name: string | null | undefined; id?: string | null; src?: string | null; size?: number; className?: string;
}) {
  const { userData } = useAuth();
  const m = memberByName(useWorkspaceMembers(), name);
  const same = m && (!id || m.id === id) ? m : null;
  const uid = id || same?.id || null;
  // You: what you picked in Profile, from /me, which is always fresh (GET-1209). Anyone else: the
  // members list, which is the users table, then what the caller brought.
  const me = userData?.user;
  const picture = uid && me?.id === uid ? me.profile_picture_url ?? null : same?.avatar || src || null;
  return <UserAvatar id={uid || (name ? `name:${name}` : null)} name={name} src={picture} size={size} className={className} />;
}
