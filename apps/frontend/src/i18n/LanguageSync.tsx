import { Fragment, useEffect, useState, type ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { applyLanguage, getAppLanguage, i18n, resolveLanguage } from "@/i18n";

// Keeps the app in the signed-in person's language (GET-1216). The profile (users.language,
// served on /me) is the truth: English when it is missing, null, unknown, or the column does not
// exist yet. Before /me answers, the app paints in the remembered language (i18n.ts bootLanguage).
//
// A language change remounts what sits under it, so every date and number formatted outside a
// translated component (lib/format.ts, appLocale) is redrawn in the new language too. It happens
// only when the language actually changes: a choice in Settings, or a first load on a new device.
export function LanguageSync({ children }: { children: ReactNode }) {
  const { userData } = useAuth();
  const [lang, setLang] = useState(getAppLanguage());
  const profileLanguage = userData?.user ? resolveLanguage(userData.user.language) : null;

  useEffect(() => {
    if (!profileLanguage) return;
    applyLanguage(profileLanguage);
    setLang(profileLanguage);
  }, [profileLanguage]);

  // Settings applies a choice right away (before /me is reloaded); follow it here too.
  useEffect(() => {
    const onChange = (l: string) => setLang(resolveLanguage(l));
    i18n.on("languageChanged", onChange);
    return () => i18n.off("languageChanged", onChange);
  }, []);

  return (
    <I18nextProvider i18n={i18n}>
      <Fragment key={lang}>{children}</Fragment>
    </I18nextProvider>
  );
}
