// PreviewAuthProvider — the credential-free stand-in for AuthProvider.
//
// Mounted by App.tsx ONLY when lib/preview.ts PREVIEW is true (dev + no Clerk
// key). Feeds the exact AuthContextType shape through the same AuthContext, so
// useAuth(), ProtectedRoute, usePlan and every page work
// untouched. userData is a fixture /me body pointing at the mock API's
// workspace; the Bearer token is a stub the mock server ignores.
//
// Reads `root.preview.role` from localStorage (`admin` default, or `member`).
import { useMemo, type ReactNode } from "react";
import { AuthContext, type AuthContextType } from "./AuthContext";

const ROLE_KEY = "root.preview.role";

function readRole(): "admin" | "member" {
  try {
    return localStorage.getItem(ROLE_KEY) === "member" ? "member" : "admin";
  } catch {
    return "admin";
  }
}

export function PreviewAuthProvider({ children }: { children: ReactNode }) {
  const role = readRole();

  // The workspace the mock API serves; keep the id in sync with preview/world.mjs.
  try { localStorage.setItem("selectedWorkspaceId", "ws-preview"); } catch { /* ignore */ }

  // Manager previews as Avery (u1); rep previews as Jordan (u2) — matching the
  // fixture world's owners/assignees so "my commitments" style filters work.
  const previewUser = role === "admin"
    ? {
        id: "u1",
        email: "avery@useroothq.com",
        name: "Avery Castellan",
        avatar: "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=96&h=96&fit=crop&crop=faces",
      }
    : {
        id: "u2",
        email: "jordan@useroothq.com",
        name: "Jordan Reyes",
        avatar: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=96&h=96&fit=crop&crop=faces",
      };

  const value = useMemo<AuthContextType>(() => ({
    user: { id: previewUser.id, email: previewUser.email },
    session: { access_token: `preview-token.${role}`, user: { id: previewUser.id, email: previewUser.email } },
    loading: false,
    userDataLoading: false,
    isAuthenticated: true,
    userData: {
      user: {
        id: previewUser.id, email: previewUser.email, name: previewUser.name,
        profile_picture_url: previewUser.avatar, is_admin: false,
        account_setup_completed_at: "2026-11-01T00:00:00Z",
      },
      team: { id: "team-preview", name: "Root" },
      workspace: { id: "ws-preview", name: "Root", icon: null, business_type: "software" },
      onboarding_completed: true,
      is_founder: role === "admin",
      workspace_role: role,   // ← the role switcher's output; roleOf() reads this
      trial: { is_active: false, ends_at: null },
      billing_enabled: true,
      plan_enforcement: false,
      self_hosted: false,
      app_commit: null,
    },
    onboardingCompleted: true,
    signIn: async () => ({ error: null }),
    signUp: async () => ({ error: null, data: null }),
    signInWithGoogle: async () => ({ error: null }),
    verifyOtp: async () => ({ error: null, data: null }),
    signOut: async () => { /* preview: nowhere to sign out to */ },
    refreshUserData: () => { /* preview: userData is static */ },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [role]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}
