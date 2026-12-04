import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { parse } from "hono/utils/cookie";
import type { Env, IntegrationContext } from "./context";

const cookieName = "__Host-jeevika-staff";
const cookieOptions = { path: "/", secure: true, httpOnly: true, sameSite: "Strict" } as const;
type StaffContext = Context<IntegrationContext>;

export function staffCookieOriginAllowed(c: StaffContext): boolean {
  return cookieOriginAllowed(c.req.raw, c.env?.STAFF_COOKIE_AUTH, c.env?.PUBLIC_ORIGIN);
}

export function isCrossSiteFetch(request: Request): boolean {
  const site = request.headers.get("Sec-Fetch-Site")?.trim().toLowerCase();
  return site === "cross-site";
}

export function cookieOriginAllowed(request: Request, enabled?: string, publicOrigin?: string) {
  const url = new URL(request.url);
  if (enabled !== "true" || url.protocol !== "https:" || publicOrigin !== url.origin) return false;
  if (isCrossSiteFetch(request)) return false;
  const origin = request.headers.get("Origin") ?? undefined;
  const site = request.headers.get("Sec-Fetch-Site")?.trim().toLowerCase();
  if (request.method === "GET" || request.method === "HEAD") {
    return origin === undefined || origin === url.origin;
  }
  if (site && site !== "same-origin") return false;
  return origin === url.origin;
}

export function staffCredential(c: StaffContext): { token: string; cookie: boolean } | null {
  const authorization = c.req.header("Authorization");
  if (authorization !== undefined) {
    return authorization.startsWith("Bearer ")
      ? { token: authorization.slice(7), cookie: false }
      : null;
  }
  if (!staffCookieOriginAllowed(c)) return null;
  const token = getCookie(c, cookieName);
  return token ? { token, cookie: true } : null;
}

export function staffSocketCookie(request: Request, env: Env): string | undefined {
  const url = new URL(request.url);
  if (env.STAFF_COOKIE_AUTH !== "true" || url.protocol !== "https:" ||
      env.PUBLIC_ORIGIN !== url.origin || request.headers.get("Origin") !== url.origin) return;
  return parse(request.headers.get("Cookie") ?? "")[cookieName];
}

export function writeStaffCookie(c: StaffContext, token: string, expires?: Date): void {
  setCookie(c, cookieName, token, {
    ...cookieOptions,
    ...(expires ? { expires } : { maxAge: 0 }),
  });
}
