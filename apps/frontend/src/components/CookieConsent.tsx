import { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { posthog, posthogReady } from '@/lib/posthog';
import { useT } from '@/i18n';

const COOKIE_CONSENT_KEY = 'root_cookie_consent';

type ConsentType = 'all' | 'essential' | null;

interface CookieConsent {
  consent: ConsentType;
  timestamp: string;
}

export function CookieConsentBanner() {
  const [showBanner, setShowBanner] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const t = useT();

  useEffect(() => {
    // No analytics key in this build (the self-host default): nothing to consent to.
    if (!import.meta.env.VITE_POSTHOG_KEY) return;
    // Check if user has already given consent
    const storedConsent = localStorage.getItem(COOKIE_CONSENT_KEY);
    if (!storedConsent) {
      // Small delay to avoid flash on page load
      const timer = setTimeout(() => setShowBanner(true), 500);
      return () => clearTimeout(timer);
    }
  }, []);

  const handleAcceptAll = () => {
    const consent: CookieConsent = {
      consent: 'all',
      timestamp: new Date().toISOString(),
    };
    localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify(consent));
    setShowBanner(false);

    // Enable analytics tracking
    enableAnalytics();
  };

  const handleAcceptEssential = () => {
    const consent: CookieConsent = {
      consent: 'essential',
      timestamp: new Date().toISOString(),
    };
    localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify(consent));
    setShowBanner(false);

    // Disable non-essential tracking
    disableAnalytics();
  };

  // PostHog is the npm client (lib/posthog.ts), which never sets window.posthog,
  // so the consent calls go to the imported instance. posthogReady() is false when
  // no key is configured.
  const enableAnalytics = () => {
    // PostHog - enable tracking
    if (posthogReady()) {
      posthog.opt_in_capturing();
    }

    // Google Analytics - enable (if used)
    if (window.gtag) {
      window.gtag('consent', 'update', {
        analytics_storage: 'granted',
      });
    }
  };

  const disableAnalytics = () => {
    // PostHog - disable tracking
    if (posthogReady()) {
      posthog.opt_out_capturing();
    }

    // Google Analytics - disable (if used)
    if (window.gtag) {
      window.gtag('consent', 'update', {
        analytics_storage: 'denied',
      });
    }
  };

  if (!showBanner) return null;

  const ROOT_BG = 'oklch(99.2% 0.002 80)';
  const ROOT_BG_SOFT = 'oklch(97.5% 0.003 80)';
  const ROOT_FG = 'oklch(14% 0.008 280)';
  const ROOT_FG_SOFT = 'oklch(40% 0.008 280)';
  const ROOT_FG_MUTE = 'oklch(58% 0.006 280)';
  const ROOT_BORDER = 'oklch(93% 0.004 280)';
  const ROOT_BORDER_STRONG = 'oklch(85% 0.005 280)';
  const ROOT_ACCENT = 'oklch(62% 0.16 38)';
  const ROOT_ACCENT_INK = 'oklch(26% 0.07 35)';

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 p-4 md:p-6">
      <div
        className="max-w-2xl mx-auto overflow-hidden"
        style={{
          background: ROOT_BG,
          border: `1px solid ${ROOT_BORDER}`,
          borderRadius: '12px',
          boxShadow: '0 10px 30px -12px rgba(0,0,0,0.18), 0 2px 6px rgba(0,0,0,0.04)',
        }}
      >
        <div className="p-5 md:p-6">
          <div className="flex items-start gap-4">
            <div className="flex-1 min-w-0">
              <div
                className="mb-3 text-[10.5px] uppercase tracking-[0.14em]"
                style={{
                  fontFamily: 'ui-monospace, "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
                  color: ROOT_FG_MUTE,
                }}
              >
                {t('logs.components.cookies.tag')}
              </div>
              <p
                className="text-[15px] font-semibold mb-1.5"
                style={{ color: ROOT_FG, letterSpacing: '-0.01em' }}
              >
                {t('logs.components.cookies.title')}
              </p>
              <p className="text-[13px] leading-[1.55] mb-4" style={{ color: ROOT_FG_SOFT }}>
                {t('logs.components.cookies.body')}{' '}
                <Link
                  to="/cookies"
                  className="underline underline-offset-2 hover:opacity-80"
                  style={{ color: ROOT_ACCENT_INK, textDecorationColor: ROOT_BORDER_STRONG }}
                >
                  {t('logs.components.cookies.cookiePolicy')}
                </Link>
                {' · '}
                <Link
                  to="/privacy"
                  className="underline underline-offset-2 hover:opacity-80"
                  style={{ color: ROOT_ACCENT_INK, textDecorationColor: ROOT_BORDER_STRONG }}
                >
                  {t('logs.components.cookies.privacyPolicy')}
                </Link>
              </p>

              {showDetails && (
                <div
                  className="p-4 mb-4 text-[12.5px] space-y-2"
                  style={{
                    background: ROOT_BG_SOFT,
                    border: `1px solid ${ROOT_BORDER}`,
                    borderRadius: '8px',
                  }}
                >
                  <div>
                    <span
                      className="font-mono text-[10.5px] uppercase tracking-[0.12em] mr-2"
                      style={{ color: ROOT_FG }}
                    >
                      {t('logs.components.cookies.essential')}
                    </span>
                    <span style={{ color: ROOT_FG_SOFT }}>
                      {t('logs.components.cookies.essentialHint')}
                    </span>
                  </div>
                  <div>
                    <span
                      className="font-mono text-[10.5px] uppercase tracking-[0.12em] mr-2"
                      style={{ color: ROOT_FG }}
                    >
                      {t('logs.components.cookies.analytics')}
                    </span>
                    <span style={{ color: ROOT_FG_SOFT }}>
                      {t('logs.components.cookies.analyticsHint')}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={handleAcceptAll}
                  className="px-4 py-2 text-[13px] font-medium transition-opacity hover:opacity-90"
                  style={{
                    background: ROOT_ACCENT,
                    color: 'oklch(99% 0.005 60)',
                    borderRadius: '8px',
                  }}
                >
                  {t('logs.components.cookies.acceptAll')}
                </button>
                <button
                  onClick={handleAcceptEssential}
                  className="px-4 py-2 text-[13px] font-medium transition-colors hover:bg-[oklch(95%_0.005_280)]"
                  style={{
                    background: 'transparent',
                    border: `1px solid ${ROOT_BORDER_STRONG}`,
                    color: ROOT_FG,
                    borderRadius: '8px',
                  }}
                >
                  {t('logs.components.cookies.essentialOnly')}
                </button>
                <button
                  onClick={() => setShowDetails(!showDetails)}
                  className="ml-1 font-mono text-[11px] uppercase tracking-[0.12em] transition-opacity hover:opacity-100"
                  style={{ color: ROOT_FG_MUTE, opacity: 0.85 }}
                >
                  {showDetails ? t('logs.components.cookies.less') : t('logs.components.cookies.details')}
                </button>
              </div>
            </div>

            <button
              onClick={handleAcceptEssential}
              className="p-1 flex-shrink-0 transition-opacity hover:opacity-70"
              style={{ color: ROOT_FG_MUTE }}
              aria-label={t('common.close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Utility function to check consent status
export function getCookieConsent(): ConsentType {
  const stored = localStorage.getItem(COOKIE_CONSENT_KEY);
  if (!stored) return null;

  try {
    const consent: CookieConsent = JSON.parse(stored);
    return consent.consent;
  } catch {
    return null;
  }
}

// Utility to check if analytics is allowed
export function isAnalyticsAllowed(): boolean {
  return getCookieConsent() === 'all';
}

// Type declaration for window
declare global {
  interface Window {
    gtag?: (command: string, action: string, params: Record<string, string>) => void;
  }
}
