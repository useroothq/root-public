import { Shield } from "lucide-react";
import { SettingsGroup, SettingsRow } from "./SettingsKit";
import { useT } from "@/i18n";

// Settings › Security in the credential-free preview. The real panel is the auth provider's own
// (contexts/auth/select.tsx → AccountSecurity, GET-577), so nothing here may import Clerk.

const icoCls = "flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] border border-border/70 bg-card text-muted-foreground [&_svg]:h-[17px] [&_svg]:w-[17px]";

/** In the credential-free preview there is no Clerk to ask. */
export function SecurityPreview() {
  const t = useT();
  return (
    <SettingsGroup title={t("settings.securityPreview.signIn")} description={t("settings.securityPreview.signInHint")}>
      <SettingsRow label={t("settings.securityPreview.method")} hint={t("settings.securityPreview.methodHint")} leading={<span className={icoCls}><Shield /></span>} />
    </SettingsGroup>
  );
}
