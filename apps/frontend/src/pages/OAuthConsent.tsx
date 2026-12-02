import { useEffect, useState } from "react";
import { useSearchParams, useLocation, Link } from "react-router-dom";
import { Eye, PenLine } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { AuthHeading, SignInLayout } from "@/components/auth/AuthLayout";
import { submitCls, SubmitArrow } from "@/contexts/auth/supabase/AuthCard";
import { authPathWithRedirect } from "@/lib/authRedirect";

const API_URL = import.meta.env.VITE_API_URL ?? "";

// Consent screen for MCP OAuth (GET-762), in the sign-in pages' dark frame (GET-1437). Grok, Claude.ai, ChatGPT and other MCP
// clients send the user here from /oauth/authorize?...; approving mints a grant for
// the current workspace and sends the browser back to the client with a code.
//
// Public route, like /cli-login: a visitor without an account signs up and comes
// straight back here with the request intact.
export default function OAuthConsent() {
  const [params] = useSearchParams();
  const location = useLocation();
  const requestId = params.get("request") || "";
  const { session, userData, loading } = useAuth();
  const workspaceId = (userData as { workspace?: { id?: string } })?.workspace?.id;
  const workspaceName = (userData as { workspace?: { name?: string } })?.workspace?.name;
  const userEmail = (userData as { user?: { email?: string } })?.user?.email;
  const signedIn = !!session?.access_token;
  const returnTo = `${location.pathname}${location.search}`;

  const [client, setClient] = useState<{ display_name: string; verified: boolean; redirect_host: string } | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "leaving" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [readOnly, setReadOnly] = useState(false);

  const appName = client?.display_name || "This app";

  useEffect(() => {
    if (!signedIn || !requestId) return;
    fetch(`${API_URL}/api/mcp-oauth/requests/${encodeURIComponent(requestId)}`, {
      headers: { Authorization: `Bearer ${session!.access_token}` },
    })
      .then(async (r) => {
        if (r.ok) return setClient(await r.json());
        const j = await r.json().catch(() => ({}));
        setError(j.error === "expired" || j.error === "already_used"
          ? "This request expired. Start the connection again from the app."
          : "This request isn't valid. Start the connection again from the app.");
        setState("error");
      })
      .catch(() => { setError("Couldn't reach Root. Reload and try again."); setState("error"); });
  }, [signedIn, requestId, session]);

  const decide = async (decision: "approve" | "deny") => {
    if (!session?.access_token || !workspaceId) return;
    setState("busy");
    try {
      const r = await fetch(`${API_URL}/api/mcp-oauth/requests/${encodeURIComponent(requestId)}/${decision}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ workspace_id: workspaceId, ...(readOnly ? { capability: "read_only" } : {}) }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.redirect_to) throw new Error("Couldn't finish. Start the connection again from the app.");
      setState("leaving");
      window.location.assign(j.redirect_to);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      setState("error");
    }
  };

  const primaryBtn = `${submitCls} !mt-5`;
  const secondaryBtn =
    "flex h-10 w-full items-center justify-center rounded-lg text-[14px] text-[#6E6D68] transition-colors hover:text-[#1D1D1B] disabled:opacity-60";
  const note = "auth-v4-sub mt-1.5";

  return (
    <SignInLayout>
      {!requestId ? (
        <AuthHeading title="Nothing to approve" sub="Start the connection from the app you're adding Root to." />
      ) : loading ? (
        <p className={note}>Checking your session…</p>
      ) : !signedIn ? (
        <>
          <AuthHeading title="Sign in to connect" sub="We'll bring you right back here." />
          <Link to={authPathWithRedirect("/login", returnTo)} className={primaryBtn}>
            Sign in <SubmitArrow />
          </Link>
          <Link to={authPathWithRedirect("/signup", returnTo)} className={`mt-1 ${secondaryBtn}`}>
            Create an account
          </Link>
        </>
      ) : state === "error" ? (
        <AuthHeading title="Couldn't connect" sub={error ?? undefined} />
      ) : state === "leaving" ? (
        <p className={note}>Taking you back to {appName}…</p>
      ) : !client ? (
        <p className={note}>One moment…</p>
      ) : (
        <>
          {/* One line: a touch smaller than the other headings so "Claude wants to use Root" fits;
              a long app name still wraps rather than overflow. */}
          <div className="mb-5 flex flex-col gap-1.5">
            <h1 className="auth-v4-title !text-[16px]">{appName} wants to use Root</h1>
            <p className="auth-v4-sub">As {userEmail || "you"} in {workspaceName || "your workspace"}</p>
          </div>

          <ul className="space-y-2.5 rounded-lg bg-[#FBFAF7] px-3.5 py-3 text-left shadow-[inset_0_0_0_1px_#E3E1DB]">
            <li className="flex items-start gap-2.5 text-[13.5px] text-[#33322F]">
              <Eye className="mt-[2px] h-4 w-4 flex-shrink-0 text-[#6E6D68]" strokeWidth={1.75} />
              <span>Read your accounts, people, deals and calls</span>
            </li>
            {!readOnly && (
              <li className="flex items-start gap-2.5 text-[13.5px] text-[#33322F]">
                <PenLine className="mt-[2px] h-4 w-4 flex-shrink-0 text-[#6E6D68]" strokeWidth={1.75} />
                <span>Record what it learns</span>
              </li>
            )}
          </ul>
          <label className="mt-3.5 flex cursor-pointer items-center gap-2 text-[13.5px] text-[#33322F]">
            <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} className="h-3.5 w-3.5 accent-[#5E7F2E]" />
            Read only
          </label>
          <p className="mt-2 text-[12.5px] text-[#9A968D]">
            It sees only what you can see. Revoke it any time in Settings.
          </p>

          <button onClick={() => decide("approve")} disabled={state === "busy" || !workspaceId} className={primaryBtn}>
            {!workspaceId ? "Preparing your workspace…" : "Allow"}
          </button>
          <button onClick={() => decide("deny")} disabled={state === "busy"} className={`mt-1 ${secondaryBtn}`}>
            Cancel
          </button>
          <p className="mt-2 text-center text-[12px] text-[#9A968D]">
            {client.verified ? `You'll return to ${client.redirect_host}` : "Only allow this if you just added Root to this app yourself."}
          </p>
        </>
      )}
    </SignInLayout>
  );
}
