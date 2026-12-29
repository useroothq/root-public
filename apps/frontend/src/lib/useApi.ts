import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

/** Calls the API as the signed-in person, scoped to the current workspace. */
export function useApi() {
  const { session, userData } = useAuth();
  const ws = (userData as any)?.workspace?.id as string | undefined;
  const call = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const token = (await freshAccessToken()) ?? session?.access_token ?? "";
    const sep = path.includes("?") ? "&" : "?";
    const r = await fetch(`${apiUrl}${path}${sep}workspaceId=${encodeURIComponent(ws ?? "")}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
      body: init?.body ? JSON.stringify({ workspaceId: ws, ...JSON.parse(String(init.body)) }) : undefined,
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error || String(r.status));
    return out as T;
  };
  return { ws, call };
}
