import { expect, it } from "vitest";
import {
  formatWebsiteCurrencyPaise,
  formatWebsiteDate,
  formatWebsiteNumber,
} from "../frontend/website/src/lib/localeFormat";
import {
  getWebsiteLocale,
  setWebsiteLocale,
  translateWebsiteCopy,
  websiteCopyCoverage,
  websiteLocales,
} from "../packages/i18n/website";

it("covers all five target locales with zero missing website UI keys and reversible copy", () => {
  const codes = Object.keys(websiteLocales) as Array<
    keyof typeof websiteLocales
  >;
  expect(codes).toEqual(["en-IN", "hi-IN", "pa-IN", "ta-IN", "te-IN"]);

  const coverage = websiteCopyCoverage();
  expect(coverage["en-IN"].translated).toBeGreaterThanOrEqual(2100);
  for (const code of codes) {
    expect(coverage[code].missing).toEqual([]);
    expect(coverage[code].translated).toBe(coverage["en-IN"].translated);
  }

  for (const key of [
    "Our Mission",
    "Sign in with password",
    "Set up organization",
    "Choose medicine",
    "Create purchase order",
    "Export billing history",
    "Complete today’s check-in",
    "Gateway sections",
    "Revoke session",
  ]) {
    for (const code of ["hi-IN", "pa-IN", "ta-IN", "te-IN"] as const) {
      const translated = translateWebsiteCopy(key, code);
      expect(translated).not.toBe(key);
      expect(translateWebsiteCopy(translated, "en-IN")).toBe(key);
    }
  }

  expect(translateWebsiteCopy("Febuxostat 40mg · Batch B-918", "te-IN")).toBe(
    "Febuxostat 40mg · Batch B-918",
  );
  expect(translateWebsiteCopy("Dr. Ananya Sharma", "hi-IN")).toBe(
    "Dr. Ananya Sharma",
  );
});

it("formats currency from integer paise, dates, and numbers according to website locale", () => {
  expect(formatWebsiteCurrencyPaise(12550, "en-IN")).toBe("₹125.50");
  expect(formatWebsiteCurrencyPaise(123456789, "hi-IN")).toContain("₹");
  expect(formatWebsiteCurrencyPaise(-505, "te-IN")).toBe("-₹5.05");
  expect(formatWebsiteNumber(123456, undefined, "en-IN")).toBe("1,23,456");
  expect(
    formatWebsiteDate(
      "2026-11-30T10:00:00.000Z",
      { dateStyle: "medium", timeZone: "Asia/Kolkata" },
      "te-IN",
    ),
  ).toBeTruthy();
});

it("persists website locale preference without storing authentication credentials", () => {
  const store = new Map<string, string>();
  const events: string[] = [];
  const originalStorage = globalThis.localStorage;
  const originalDocument = globalThis.document;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      dispatchEvent: (event: Event) => {
        events.push(event.type);
        return true;
      },
    },
  });
  try {
    setWebsiteLocale("te-IN");
    expect(getWebsiteLocale()).toBe("te-IN");
    expect([...store.keys()]).toEqual(["jeevika.website.locale"]);
    expect([...store.values()]).toEqual(["te-IN"]);
    expect(events).toEqual(["jeevika:locale-change"]);
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: originalStorage,
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: originalDocument,
    });
  }
});
