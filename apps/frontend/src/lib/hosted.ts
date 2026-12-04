// The one door between the app and Root Cloud's private layer (GET-754, narrowed by GET-1722).
//
// Every feature is open source. What stays private is running Root Cloud: Clerk sign-in, billing
// and usage, the operator's admin tools and Cloud's own contact link. That code lives in
// src/hosted/, which the open-source export leaves out, so nothing outside src/hosted/ may import
// from it (scripts/check-hosted-imports.mjs enforces that). src/hosted/index.ts default-exports a
// HostedRegistry, and public code reads the few slots below, falling back to the self-host
// behaviour when a slot is empty.
//
// import.meta.glob with no match returns {}, so a checkout without src/hosted/ still
// typechecks, builds and boots on Supabase Auth: `hosted` is simply {}.
import type { ComponentType, ReactNode } from "react";
import type { ExtraSettingsRow } from "@/components/settings/settingsNav";
import type { SignInFormProps, SignUpFormProps, InviteSignUpProps, AccountSecurityProps } from "@/contexts/auth/slotTypes";

/** A lazily loaded component, the shape React.lazy takes. Keeps hosted pages out of the main chunk. */
export type Loader<P = object> = () => Promise<{ default: ComponentType<P> }>;

/** A settings rail row the hosted layer adds (the operator's Admin row). */
export type HostedSettingsRow = ExtraSettingsRow;

/** What Settings hands a hosted section (Billing, Usage, Admin). */
export interface HostedSettingsSectionProps {
  token: string;
  workspaceId: string;
}

export interface HostedRegistry {
  /** Clerk sign-in (Cloud). Absent → Supabase Auth, the self-host provider. */
  auth?: {
    clerk?: {
      Provider: Loader<{ children: ReactNode }>;
      SignInForm: Loader<SignInFormProps>;
      SignUpForm: Loader<SignUpFormProps>;
      InviteSignUp: Loader<InviteSignUpProps>;
      AccountSecurity: Loader<AccountSecurityProps>;
      SsoCallback: Loader;
    };
  };
  /** <Route> elements mounted signed in but outside the app shell (the operator's admin tools). */
  fullScreenRoutes?: ReactNode;
  settings?: {
    /** Section id → the whole section: billing, usage and the operator's admin. */
    sections?: Record<string, ComponentType<HostedSettingsSectionProps>>;
    navRows?: HostedSettingsRow[];
    /** Whether this sign-in email is the operator's (Cloud's Admin row). Absent → nobody is. */
    isOwner?: (email: string) => boolean;
  };
  /** Where "Contact us" goes (config/contact.ts). Absent → VITE_CONTACT_URL, else the project's site. */
  contactUrl?: string;
}

const mods = import.meta.glob<{ default: HostedRegistry }>("../hosted/index.ts", { eager: true });

export const hosted: HostedRegistry = Object.values(mods)[0]?.default ?? {};

/** True when this build is Root Cloud's (carries src/hosted/), false for an open-source build. */
export const IS_HOSTED = Object.keys(mods).length > 0;
