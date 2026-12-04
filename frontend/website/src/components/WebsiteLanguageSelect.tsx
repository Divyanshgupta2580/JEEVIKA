import { useEffect, useState } from "react";
import {
  getWebsiteLocale,
  setWebsiteLocale,
  websiteLocaleEvent,
  websiteLocales,
  type WebsiteLocale,
} from "../../../../packages/i18n/website-preferences";

export function WebsiteLocalizationRuntime() {
  useEffect(() => {
    let locale = getWebsiteLocale();
    let cancelled = false;
    let loading = false;
    let stop: (() => void) | undefined;

    const load = () => {
      if (locale === "en-IN" || loading || stop) return;
      loading = true;
      void import("../../../../packages/i18n/website")
        .then(({ startWebsiteLocalization }) => {
          if (!cancelled && locale !== "en-IN") {
            stop = startWebsiteLocalization(locale);
          }
        })
        .catch(() => {
          if (!cancelled) setWebsiteLocale("en-IN");
        })
        .finally(() => {
          loading = false;
        });
    };
    const update = (event: Event) => {
      locale = (event as CustomEvent<WebsiteLocale>).detail;
      load();
    };
    document.documentElement.lang = "en-IN";
    document.addEventListener(websiteLocaleEvent, update);
    load();
    return () => {
      cancelled = true;
      document.removeEventListener(websiteLocaleEvent, update);
      stop?.();
    };
  }, []);
  return null;
}

export function useWebsiteLocale() {
  const [locale, setLocale] = useState<WebsiteLocale>(() => getWebsiteLocale());
  useEffect(() => {
    const update = (event: Event) => setLocale((event as CustomEvent<WebsiteLocale>).detail);
    document.addEventListener(websiteLocaleEvent, update);
    return () => document.removeEventListener(websiteLocaleEvent, update);
  }, []);

  return locale;
}

export function WebsiteLanguageSelect({ inline = false }: { inline?: boolean } = {}) {
  const locale = useWebsiteLocale();
  const containerClass = inline
    ? "inline-flex items-center gap-1.5 rounded-xl border border-[#CEDAD3] bg-[#FFFDF8] px-3 py-1.5 min-h-[38px] text-xs font-semibold text-[#0E2420] shadow-sm transition-colors hover:border-[#047C61]"
    : "jvk-floating-locale fixed bottom-4 right-4 z-[100] flex items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-2 text-xs font-semibold text-slate-700 shadow-lg backdrop-blur";

  return (
    <label className={containerClass}>
      <span className="sr-only">Language</span>
      <select
        data-website-locale
        aria-label="Choose language"
        className="min-h-0 h-auto border-0 bg-transparent py-0.5 text-xs font-semibold text-slate-700 outline-none cursor-pointer"
        value={locale}
        onChange={(event) => {
          const selected = event.target.value as WebsiteLocale;
          setWebsiteLocale(selected);
        }}
      >
        {Object.entries(websiteLocales).map(([code, name]) => (
          <option key={code} value={code}>{name}</option>
        ))}
      </select>
    </label>
  );
}
