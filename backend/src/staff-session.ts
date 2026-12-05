import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Principal } from "../../packages/shared/integration";
import { parseAmr, PRIVILEGED_STAFF_ROLES } from "./auth-crypto";
import type { Env, IntegrationContext, StaffSessionAuth } from "./context";
import { tenantDb } from "./database";
import { sessionOrgId, tokenHash } from "./security";

export function clinicalOriginAllowed(request: Request, env?: Env) {
  const site = request.headers.get("Sec-Fetch-Site")?.trim().toLowerCase();
  if (site === "cross-site") return false;
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  if (origin === (env?.PUBLIC_ORIGIN ?? new URL(request.url).origin)) return true;
  return configuredBrowserOrigin(origin, env);
}

/**
 * Top-level browser navigations (e.g., clicking external links with UTM tags) send
 * `Sec-Fetch-Site: cross-site` with `Sec-Fetch-Mode: navigate` and `Sec-Fetch-Dest: document`.
 * Only allow those on public HTML/SPA routes; keep APIs, webhooks, subresources, and iframes fail-closed.
 */
export function isPublicDocumentNavigation(request: Request, path: string): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (
    path.startsWith("/api/") ||
    path === "/healthz" ||
    path === "/openapi.json" ||
    path === "/docs"
  ) {
    return false;
  }
  if (request.headers.get("Origin") || request.headers.get("Authorization")) {
    return false;
  }
  const mode = request.headers.get("Sec-Fetch-Mode")?.trim().toLowerCase();
  const dest = request.headers.get("Sec-Fetch-Dest")?.trim().toLowerCase();
  return mode === "navigate" && dest === "document";
}

export function configuredBrowserOrigin(origin: string, env?: Env) {
  if (env?.PUBLIC_ORIGIN?.split(",").some((entry) => entry.trim() === origin)) return true;
  return (
    env?.ENVIRONMENT !== "production" &&
    /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin)
  );
}

// Explicit deployment grants are scoped to a verified organization and staff ID.
export function effectiveStaffRole(env: Env, orgId: string, userId: string, role: Principal["role"]) {
  if (role !== "HOSPITAL_ADMIN") return role;
  const grant = `${orgId}/${userId}`;
  if (env.PLATFORM_SUPER_ADMINS?.split(",").some((item) => item.trim() === grant))
    return "SUPER_ADMIN";
  return env.ORGANIZATION_OWNERS?.split(",").some((item) => item.trim() === grant)
    ? "OWNER" : role;
}

export async function validateStaffSession(env: Env, token: string): Promise<{
  principal: Principal;
  expiresAt: string;
  sessionAuth: StaffSessionAuth;
} | null> {
  const orgId = sessionOrgId(token, "staff");
  if (!orgId) return null;
  const digest = await tokenHash(token);
  const row = await tenantDb({ db: env.DB, orgId })
    .statement(
      `SELECT u.id, u.clinic_id, COALESCE(r.role, u.role) AS role, s.expires_at,
        s.device_id, s.device_label, s.amr_json, s.step_up_until,
        COALESCE(m.verified, 0) AS mfa_verified
      FROM sessions s
      JOIN users u ON u.org_id = s.org_id AND u.id = s.user_id
      LEFT JOIN staff_clinic_roles r ON r.org_id=u.org_id AND r.clinic_id=u.clinic_id AND r.user_id=u.id
        AND ((r.role='CLINIC_ADMIN' AND u.role='CASHIER') OR (r.role='STAT_NURSE' AND u.role='NURSE'))
      LEFT JOIN staff_mfa_factors m ON m.org_id = u.org_id AND m.user_id = u.id
      WHERE s.org_id = :org AND s.token_hash = ? AND s.expires_at > ?`,
      digest,
      new Date().toISOString(),
    )
    .first<{
      id: string;
      clinic_id: string;
      role: Principal["role"];
      expires_at: string;
      device_id: string | null;
      device_label: string | null;
      amr_json: string | null;
      step_up_until: string | null;
      mfa_verified: number;
    }>();
  if (!row || !(Date.parse(row.expires_at) > Date.now())) return null;
  const principal: Principal = {
    orgId,
    userId: row.id,
    clinicId: row.clinic_id,
    role: effectiveStaffRole(env, orgId, row.id, row.role),
  };
  const amr = parseAmr(row.amr_json);
  const verifiedFactor = (amr.includes("pwd") && (amr.includes("totp") || amr.includes("recovery"))) ||
    (amr.includes("passkey") && amr.includes("uv"));
  if (env.ENFORCE_PRIVILEGED_MFA === "true" && PRIVILEGED_STAFF_ROLES.has(principal.role) && !verifiedFactor)
    return null;
  return {
    principal,
    expiresAt: row.expires_at,
    sessionAuth: {
      tokenHash: digest,
      expiresAt: row.expires_at,
      amr,
      stepUpUntil: row.step_up_until,
      mfaVerified: row.mfa_verified === 1,
      deviceId: row.device_id,
      deviceLabel: row.device_label,
    },
  };
}

export function hasActiveStepUp(sessionAuth: StaffSessionAuth | undefined): boolean {
  if (!sessionAuth?.stepUpUntil) return false;
  return Date.parse(sessionAuth.stepUpUntil) > Date.now();
}

export function assertStepUpIfRequired(c: Context<IntegrationContext>) {
  const sessionAuth = c.get("staffSessionAuth");
  if (!sessionAuth) return;
  const enforced = c.env?.ENFORCE_STEP_UP === "true" || sessionAuth.mfaVerified;
  if (enforced && !hasActiveStepUp(sessionAuth)) {
    throw new HTTPException(403, {
      message: "Step-up verification required for this privileged operation",
    });
  }
}
