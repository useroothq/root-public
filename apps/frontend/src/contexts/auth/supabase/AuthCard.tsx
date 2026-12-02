import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";

// The self-host sign-in / sign-up forms' heading and footer (Supabase Auth). The page draws the
// frame, in the website v2 design (components/auth/AuthLayout.tsx, GET-958): the card on sign-in,
// the left column on sign-up. This draws what sits inside it: the heading in the website's light
// Host Grotesk, the form, and `footer`, one quiet line under it (what happens next, or the way to
// the other form).
export function AuthCard({ heading, sub, footer, children }: {
  /** No longer drawn (the card dropped its title bar); kept so callers need not change. */
  title?: string;
  heading: string;
  sub?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="relative z-10 w-full">
      <h1 className="auth-v4-title">{heading}</h1>
      {sub && <p className="auth-v4-sub mt-1.5">{sub}</p>}
      {children}
      {footer && <div className="mt-5 text-center text-[13.5px] text-[#6E6D68]">{footer}</div>}
    </div>
  );
}

/** A labelled field: the label stays visible while typing, the hint sits under the input. */
export function Field({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-[13px] font-medium text-[#1D1D1B]">{label}</label>
      {children}
      {hint && <p className="text-[12.5px] text-[#9A968D]">{hint}</p>}
    </div>
  );
}

// The auth pages' fields and buttons, in Root's light design (GET-1657).
export const inputCls =
  "h-11 rounded-[10px] border-0 bg-white px-3 text-[14px] font-normal text-[#1D1D1B] shadow-[inset_0_0_0_1px_#E3E1DB] placeholder:text-[#9A968D] " +
  "focus-visible:shadow-[inset_0_0_0_1px_#1D1D1B,0_0_0_3px_rgba(127,194,65,0.18)] focus-visible:ring-0 focus-visible:ring-offset-0";

const submitBase =
  "mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-[10px] px-4 text-[14px] font-medium text-[#FBFAF7] " +
  "transition-colors focus-visible:ring-2 focus-visible:ring-[rgba(127,194,65,0.35)] disabled:opacity-60";

/** Sign in and sign up: the same ink button (GET-1657). */
export const submitCls = `${submitBase} bg-[#1D1D1B] hover:bg-[#33322F]`;
export const submitAccentCls = submitCls;

export const linkCls = "font-medium text-[#5E7F2E] hover:text-[#4B6A22]";

export function SubmitArrow() {
  return <ArrowRight className="h-4 w-4" aria-hidden="true" />;
}
