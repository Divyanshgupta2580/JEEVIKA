export const websiteLocales = {
  "en-IN": "English",
  "hi-IN": "हिन्दी",
  "pa-IN": "ਪੰਜਾਬੀ",
  "ta-IN": "தமிழ்",
  "te-IN": "తెలుగు",
} as const;

export type WebsiteLocale = keyof typeof websiteLocales;
export const websiteLocaleEvent = "jeevika:locale-change";

const localeStorageKey = "jeevika.website.locale";

export function getWebsiteLocale(): WebsiteLocale {
  try {
    const saved = localStorage.getItem(localeStorageKey);
    if (saved && Object.getOwnPropertyDescriptor(websiteLocales, saved)) {
      return saved as WebsiteLocale;
    }
  } catch {
    // Private browsing can disable storage.
  }
  return "en-IN";
}

export function setWebsiteLocale(locale: WebsiteLocale) {
  try {
    localStorage.setItem(localeStorageKey, locale);
  } catch {
    // The selected language remains active for this page view.
  }
  document.dispatchEvent(
    new CustomEvent(websiteLocaleEvent, { detail: locale }),
  );
}
