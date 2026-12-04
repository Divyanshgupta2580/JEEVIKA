import type { Context } from "hono";
import { generateCookie } from "hono/cookie";
import { parse } from "hono/utils/cookie";
import type { Env } from "./context";
import { cookieOriginAllowed } from "./staff-cookie";

const name = "__Host-jeevika-patient";
const options = { path: "/", secure: true, httpOnly: true, sameSite: "Strict" } as const;
type PatientContext = Pick<Context, "req" | "header"> & { env: Env };

export const patientCookieMode = "patient-cookie";

export function patientCookieRequested(c: PatientContext) {
  return c.req.header("X-Jeevika-Session") === patientCookieMode;
}

export function patientCookieAllowed(c: PatientContext) {
  return cookieOriginAllowed(c.req.raw, c.env?.PATIENT_COOKIE_AUTH, c.env?.PUBLIC_ORIGIN);
}

export function patientCredential(c: PatientContext) {
  const auth = c.req.header("Authorization");
  if (auth !== undefined) return auth.startsWith("Bearer ") ? auth.slice(7) : undefined;
  if (patientCookieAllowed(c)) return parse(c.req.header("Cookie") ?? "", name)[name];
}

export function patientSessionResponse(c: PatientContext, session: { token: string; expiresAt: string }) {
  if (!patientCookieRequested(c)) return session;
  c.header("Set-Cookie", generateCookie(name, session.token, { ...options, expires: new Date(session.expiresAt) }), { append: true });
  return { expiresAt: session.expiresAt, sessionMode: "cookie" as const };
}

export function clearPatientCookie(c: PatientContext) {
  c.header("Set-Cookie", generateCookie(name, "", { ...options, maxAge: 0 }), { append: true });
}

export function hasPatientCookie(c: PatientContext) {
  return Boolean(parse(c.req.header("Cookie") ?? "", name)[name]);
}
