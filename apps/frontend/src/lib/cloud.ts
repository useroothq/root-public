// The one door between the public app and the Workspace (Cloud) layer — GET-754.
//
// Everything that only runs on app.useroothq.com lives under src/cloud/ (Clerk sign-in
// included, in src/cloud/auth/clerk/). The open-source export is this repo minus that folder, so
// nothing outside src/cloud/ may import from it (scripts/check-cloud-imports.mjs enforces that).
// Instead, src/cloud/index.ts default-exports a CloudRegistry, and public code reads the slots
// it needs from `cloud` below, falling back to the self-host behaviour when a slot is empty.
//
// import.meta.glob with no match returns {}, so a checkout without src/cloud/ still
// typechecks, builds and boots: `cloud` is simply {}.
import type { ComponentType, ReactNode } from "react";
import type { ExtraSettingsRow } from "@/components/settings/settingsNav";
import type { InboxRead } from "@/components/priorities/inboxModel";
import type { SignInFormProps, SignUpFormProps, InviteSignUpProps, AccountSecurityProps } from "@/contexts/auth/slotTypes";

/** A lazily loaded component, the shape React.lazy takes. Keeps cloud pages out of the main chunk. */
export type Loader<P = object> = () => Promise<{ default: ComponentType<P> }>;

/** A component slot whose props the public caller decides (variants, sections, panels). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CloudComponent = ComponentType<any>;

/** A settings rail row the Workspace layer adds: placed before the public row `before` (else at
 *  the end of its group), and shown only when `show` says so for this viewer. */
export type CloudSettingsRow = ExtraSettingsRow;

/** What Settings hands a Workspace-layer section. */
export interface CloudSettingsSectionProps {
  token: string;
  workspaceId: string;
}

/** A variant the public page may warm ahead of rendering it (see lib/preloadable.ts). */
export type { Preloadable } from "@/lib/preloadable";

/** A small link on a Priorities item to where the job that made it lives (cloud.shell.priorities). */
export type ItemChip = { name: string; href: string; title: string };

/** A Workspace-layer object the Accounts list can be narrowed to (the API's account scope). */
export interface AccountScope {
  /** The query parameter that names it, on the page's URL and on GET /api/companies/list. */
  param: string;
  /** The list answer's field that names it: { id, name }. */
  field: string;
  /** The toolbar chip's words for its name, its tooltip, and the clear button's label. */
  chip: (name: string) => string;
  title: string;
  clearLabel: string;
}

export interface CloudRegistry {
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

  /** Optional setup controls below an integration's connection status. */
  integrationSetup?: ComponentType<{ provider: string; token: string; workspaceId: string; canManage: boolean }>;
  /** Built-in cards in the Integrations grid, before the add card (the Meeting bot, GET-1413). Each
   *  renders nothing on a tab or a server where it does not apply. */
  integrationCards?: ComponentType<{ token: string; workspaceId: string; side: "personal" | "company" }>;
  /** <Route> elements mounted inside the app shell (sidebar and top bar). */
  routes?: ReactNode;
  /** In-app workflows on the Team plan (GET-1438): the Workflows list and /workflows/:id. Absent, the
   *  public read-only list and page. */
  workflows?: { List: Loader; Route: Loader };
  /** <Route> elements mounted signed in but outside the app shell (the admin tools). */
  fullScreenRoutes?: ReactNode;
  /** <Route> elements mounted at the app root, outside sign-in (the /live dashboard). */
  publicRoutes?: ReactNode;
  /** Cloud versions of public pages; public code renders its own fallback when absent. */
  variants?: Partial<Record<"home" | "reporting", CloudComponent>>;
  /**
   * Settings > Knowledge's Cloud parts. The page itself is open source since 2026-10-29
   * (components/knowledge: the library, the company repo bar, Intelligence with the ICP). Absent →
   * every Intelligence card opens its file, and there is no "Rebuild ICP scoring".
   */
  knowledge?: {
    /** The Settings pages an Intelligence card opens in place (?page=…): Cloud has "icp" and "win-loss". */
    pages?: readonly string[];
    /** The learned ICP scorer is turned on, so the ICP file's menu offers "Rebuild ICP scoring" (GET-878). */
    learnedScoring?: boolean;
  };
  settings?: {
    /** Section id → the whole section. "billing" is the workspace plans' Billing section. */
    sections?: Record<string, ComponentType<CloudSettingsSectionProps>>;
    navRows?: CloudSettingsRow[];
    /** Groups appended to Settings → General (Cloud: Brains, GET-839). */
    generalGroups?: ComponentType[];
    /** Whether this sign-in email is the operator's (Cloud's Admin row). Absent → nobody is. */
    isOwner?: (email: string) => boolean;
  };
  shell?: {
    /** Priorities' "After your meetings": Home's read (/api/home). Absent → only "To approve".
     *  `useItemChip` (a hook): where the built-in job that made an item lives, as a small link. */
    priorities?: {
      meetings: (args: { ws: string; scope: string; token?: string }) => Promise<InboxRead>;
      useItemChip?: (args: { ws: string; token: string; open: boolean }) => (builtinKey: string | null) => ItemChip | null;
    };
    /** Workspace-layer pages that draw their own top bar (GET-864). */
    ownsTopBar?: (pathname: string) => boolean;
  };
  /** Deals open as their own page (/accounts/:id/deals/:dealId, GET-1008) on the workspace plans.
   *  Absent → a deal is listed on its account and never opens (the API plan, the open-source build).
   *  Public code asks hooks/useDealPages, which adds the plan check. */
  dealPages?: boolean;
  /** The Accounts list narrowed to a Workspace-layer object's accounts (?<param>=<id>, GET-873). */
  accounts?: { scope?: AccountScope };
  /** Where "Contact us" goes (config/contact.ts). Absent → VITE_CONTACT_URL, else the project's site. */
  contactUrl?: string;
  /** The MCP tools Cloud's server adds after `score` (read_intelligence, GET-1042). */
  mcpTools?: string[];
}

const mods = import.meta.glob<{ default: CloudRegistry }>("../cloud/index.ts", { eager: true });

export const cloud: CloudRegistry = Object.values(mods)[0]?.default ?? {};

/** True when this build carries the Workspace layer (Cloud), false for an open-source build. */
export const HAS_CLOUD = Object.keys(mods).length > 0;
