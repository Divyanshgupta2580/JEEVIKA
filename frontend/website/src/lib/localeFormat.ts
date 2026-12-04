import {
  getWebsiteLocale,
  type WebsiteLocale,
} from "../../../../packages/i18n/website-preferences";

/**
 * Formats integer paise as locale-grouped rupee currency without floating-point math.
 */
export function formatWebsiteCurrencyPaise(
  paise: number,
  locale: WebsiteLocale = getWebsiteLocale(),
): string {
  const truncated = Math.trunc(paise);
  const absolute = Math.abs(truncated);
  const rupees = Math.trunc(absolute / 100);
  const remPaise = absolute % 100;
  const formattedRupees = new Intl.NumberFormat(locale, {
    useGrouping: true,
    maximumFractionDigits: 0,
  }).format(rupees);
  const sign = truncated < 0 ? "-" : "";
  return `${sign}₹${formattedRupees}.${String(remPaise).padStart(2, "0")}`;
}

export function formatWebsiteNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
  locale: WebsiteLocale = getWebsiteLocale(),
): string {
  return new Intl.NumberFormat(locale, options).format(value);
}

export function formatWebsiteDate(
  value: Date | number | string,
  options: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeZone: "Asia/Kolkata",
  },
  locale: WebsiteLocale = getWebsiteLocale(),
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Kolkata",
    ...options,
  }).format(date);
}

export function formatWebsiteDateTime(
  value: Date | number | string,
  options: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  },
  locale: WebsiteLocale = getWebsiteLocale(),
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Kolkata",
    ...options,
  }).format(date);
}
