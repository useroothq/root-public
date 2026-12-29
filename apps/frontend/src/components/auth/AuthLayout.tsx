import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import "@fontsource-variable/inter-tight";
import { IS_CLERK } from "@/lib/authProvider";
import "./authLayout.css";

// The sign-in and sign-up pages (GET-1657, was GET-1437): Root's light design. A paper page, the root
// wordmark above one white card with a hairline, the terms under it. Both pages are the same frame; only the
// form inside differs. The form is the auth provider's (contexts/auth/select.tsx): Clerk's widget on
// Cloud or the email form on self-host, each styled to match (cloud/auth/clerk/appearance.ts,
// contexts/auth/supabase/AuthCard.tsx). The way to the other page is the form's own footer line.

/** The page's tokens. */
export const AUTH_V2 = {
  bg: "#FBFAF7",
  card: "#FFFFFF",
  field: "#FFFFFF",
  ink: "#1D1D1B",
  ink2: "#33322F",
  muted: "#6E6D68",
  faint: "#9A968D",
  line: "#E3E1DB",
  accent: "#066B39",
  font: "'Inter Tight Variable', ui-sans-serif, system-ui, -apple-system, sans-serif",
  mono: "ui-monospace, Menlo, monospace",
} as const;

/** A form's heading. The Cloud (Clerk) forms draw it above the widget; the self-host forms draw
 *  their own (contexts/auth/supabase/AuthCard.tsx) with the same classes. */
export function AuthHeading({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="mb-5 flex flex-col gap-1.5">
      <h1 className="auth-v4-title">{title}</h1>
      {sub && <p className="auth-v4-sub">{sub}</p>}
    </div>
  );
}

/** The simplified Root lockup (dot-matrix R mark + geometric wordmark). */
function Wordmark() {
  return (
    <svg viewBox="0 0 245 64" height="28" role="img" aria-label="Root" fill="#181916">
      <rect x="5" y="5" width="14" height="14" rx="7" />
      <rect x="25" y="5" width="14" height="14" rx="7" />
      <rect x="45" y="5" width="14" height="14" rx="7" />
      <rect x="5" y="25" width="14" height="34" rx="7" />
      <rect x="25" y="25" width="14" height="14" rx="7" />
      <rect x="45" y="45" width="14" height="14" rx="7" />
      <g fill="#181916" transform="translate(77 0)">
        <path d="M2 57V18H13.5V24Q18 17 34 17V28.5Q14 28 14 42V57ZM130 18H138V6H150V18H163V28H150V46.5H163V57H138V28H130Z" />
        <path fillRule="evenodd" d="M38 29q0 -12 12 -12h17q12 0 12 12v17q0 12 -12 12h-17q-12 0 -12 -12ZM49.5 30q0 -2.5 2.5 -2.5h13q2.5 0 2.5 2.5v15q0 2.5 -2.5 2.5h-13q-2.5 0 -2.5 -2.5Z" />
        <path fillRule="evenodd" d="M85 29q0 -12 12 -12h17q12 0 12 12v17q0 12 -12 12h-17q-12 0 -12 -12ZM96.5 30q0 -2.5 2.5 -2.5h13q2.5 0 2.5 2.5v15q0 2.5 -2.5 2.5h-13q-2.5 0 -2.5 -2.5Z" />
      </g>
    </svg>
  );
}

function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="auth-v4 antialiased">
      <main className="auth-v4-main">
        {IS_CLERK ? (
          <a href="https://useroothq.com" className="auth-v4-brand" aria-label="Root"><Wordmark /></a>
        ) : (
          <div className="auth-v4-brand" aria-label="Root"><Wordmark /></div>
        )}
        <div className="auth-v4-card">{children}</div>
        <p className="auth-v4-legal">
          By continuing you agree to our{" "}
          {IS_CLERK ? (
            <>
              <a href="https://www.useroothq.com/terms">Terms</a> and{" "}
              <a href="https://www.useroothq.com/privacy">Privacy Policy</a>.
            </>
          ) : (
            <>
              <Link to="/terms">Terms</Link> and{" "}
              <Link to="/privacy">Privacy Policy</Link>.
            </>
          )}
        </p>
      </main>
    </div>
  );
}

// signUpHref / signUpLabel are no longer drawn (the form's footer carries the link); kept so
// callers need not change.
export function SignInLayout({ children }: { children: ReactNode; signUpHref?: string; signUpLabel?: string }) {
  return <AuthFrame>{children}</AuthFrame>;
}

export function SignUpLayout({ children }: { children: ReactNode }) {
  return <AuthFrame>{children}</AuthFrame>;
}
