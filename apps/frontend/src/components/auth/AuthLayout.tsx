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
  accent: "#5E7F2E",
  sprout: "#7FC241",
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

/** The root wordmark: letters cut from one brick, the t grows a sprout. */
function Wordmark() {
  return (
    <svg viewBox="0 -16 186 96" height="28" role="img" aria-label="Root">
      <g fill={AUTH_V2.ink}>
        <rect x="0" y="20" width="13" height="50" rx="2.5" />
        <rect x="0" y="20" width="31" height="13" rx="2.5" />
        <path fillRule="evenodd" d="M48 20h26a12 12 0 0 1 12 12v26a12 12 0 0 1-12 12H48a12 12 0 0 1-12-12V32a12 12 0 0 1 12-12ZM50 45a11 11 0 1 0 22 0a11 11 0 1 0-22 0Z" />
        <path fillRule="evenodd" d="M104 20h26a12 12 0 0 1 12 12v26a12 12 0 0 1-12 12h-26a12 12 0 0 1-12-12V32a12 12 0 0 1 12-12ZM106 45a11 11 0 1 0 22 0a11 11 0 1 0-22 0Z" />
        <rect x="155" y="6" width="13" height="64" rx="2.5" />
        <rect x="148" y="20" width="31" height="13" rx="2.5" />
        <rect x="155" y="57" width="23" height="13" rx="2.5" />
      </g>
      <path d="M161.5 6V-5" stroke={AUTH_V2.sprout} strokeWidth="3.2" strokeLinecap="round" />
      <path d="M161.5 -2c-1.8-5.6-6.6-7.6-11.4-6.8.8 5.2 4.8 8.2 11.4 6.8Z" fill={AUTH_V2.sprout} />
      <path d="M161.5 -4.2c2-5 6.7-6.8 11-5.9-1 4.8-5.2 7.4-11 5.9Z" fill={AUTH_V2.sprout} />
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
