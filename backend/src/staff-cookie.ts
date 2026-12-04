import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { parse } from "hono/utils/cookie";
import type { Env, IntegrationContext } from "./context";

const cookieName = "__Host-jeevika-staff";
const cookieOptions = { path: "/", secure: true, httpOnly: true, sameSite: "Strict" } as const;
type StaffContext = Context<IntegrationContext>;

export function staffCookieOriginAllowed(c: StaffContext): boolean {
  const url = new URL(c.req.url);
  if (c.env?.STAFF_COOKIE_AUTH !== "true" || url.protocol !== "https:" ||
      c.env.PUBLIC_ORIGIN !== url.origin) return false;
  const origin = c.req.header("Origin");
  if (c.req.method === "GET" || c.req.method === "HEAD") {
    return origin === undefined || origin === url.origin;
  }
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
