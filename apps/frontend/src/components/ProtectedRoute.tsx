import { useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useT } from '@/i18n';
import { signInPathFor } from '@/lib/connectSources';

interface ProtectedRouteProps {
  children: React.ReactNode;
}

export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { isAuthenticated, loading, userDataLoading, userData, meError, refreshUserData } = useAuth();
  const t = useT();
  const location = useLocation();
  const unavailable = isAuthenticated && !userData && meError === 'unavailable';
  // While the server can't load this person, retry quietly every 15 seconds.
  useEffect(() => {
    if (!unavailable) return;
    const timer = window.setInterval(() => refreshUserData(), 15000);
    return () => window.clearInterval(timer);
  }, [unavailable, refreshUserData]);

  // Only block the UI on the initial auth check, OR while we're fetching
  // userData for the first time. Once we have userData, background
  // refreshes (TOKEN_REFRESHED, tab-focus revalidations, workspace
  // switches) happen silently — the page stays mounted with stale data.
  const showInitialLoader = loading || (userDataLoading && !userData && !unavailable);

  if (showInitialLoader) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <div className="flex flex-col items-center gap-4">
          <div className="h-8 w-8 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
          <p className="text-sm text-muted-foreground">{t("shell.loading")}</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    // A connect link from the chat (GET-1676) comes back to itself after sign-in.
    return <Navigate to={signInPathFor(location.pathname, location.search)} replace />;
  }

  // The server could not load this person. Without them there is no workspace, so the
  // first-run gate (/welcome) can't run: stop here instead of showing an empty app.
  if (unavailable) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-6">
        <div className="max-w-md rounded-2xl border border-border p-8 text-center">
          <h1 className="text-lg font-semibold tracking-tight text-foreground">{t("shell.unavailableTitle")}</h1>
          <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{t("shell.unavailableBody")}</p>
          <button type="button" onClick={() => refreshUserData()}
            className="mt-6 inline-flex items-center justify-center rounded-md bg-foreground px-4 py-2 text-[13px] font-semibold text-background hover:opacity-90">
            {t("shell.tryAgain")}
          </button>
        </div>
      </div>
    );
  }

  // The agent-onboarding gate lives in AppRoutes: until the workspace is
  // onboarded, the whole app shell is replaced by the full-screen Connect
  // screen (no sidebar). ProtectedRoute only guards authentication.
  return <>{children}</>;
}
