import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { principalRoles } from "../../../packages/shared/roles";
import { parseAmr, verifyTotpCode } from "../auth-crypto";
import { incrementAuthLimit } from "../auth-rate";
import type { IntegrationContext } from "../context";
import { tenantDb } from "../database";
import { equalHash, passwordHash, tokenHash } from "../security";
import { staffAccess, staffBody } from "../staff-access";
import { staffCookieOriginAllowed, writeStaffCookie } from "../staff-cookie";
import { hasActiveStepUp } from "../staff-session";
import { openTotpSecretWithStatus, sealTotpSecret } from "../totp-storage";

const roles = principalRoles.filter((role) => role !== "PATIENT");
const referencePattern = /^[0-9a-f]{64}$/;
const maximumSessions = 25;
type StaffContext = Context<IntegrationContext>;

const revokeBody = z.strictObject({
  password: z.string().min(1).max(200).optional(),
  totpCode: z.string().trim().regex(/^\d{6}$/).optional(),
});

async function ownSessions(c: StaffContext) {
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  if (!sessionAuth) throw new HTTPException(401, { message: "Staff session required" });
  const current = sessionAuth.tokenHash;
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  const { results } = await db
    .statement(
      `SELECT token_hash, expires_at, device_id, device_label, last_seen_at, amr_json, step_up_until
       FROM sessions
       WHERE org_id = :org AND user_id = ? AND expires_at > ?
       ORDER BY (token_hash = ?) DESC, expires_at DESC, token_hash LIMIT ?`,
      principal.userId,
      new Date().toISOString(),
      current,
      maximumSessions + 1,
    )
    .all<{
      token_hash: string;
      expires_at: string;
      device_id: string | null;
      device_label: string | null;
      last_seen_at: string | null;
      amr_json: string | null;
      step_up_until: string | null;
    }>();
  if (results[0]?.token_hash !== current) {
    throw new HTTPException(401, { message: "Staff session expired or revoked" });
  }
  return {
    current,
    principal,
    sessionAuth,
    db,
    limited: results.length > maximumSessions,
    sessions: await Promise.all(
      results.slice(0, maximumSessions).map(async (row) => ({
        id: await tokenHash(`staff-session-reference:${row.token_hash}`),
        hash: row.token_hash,
        expiresAt: row.expires_at,
        current: row.token_hash === current,
        deviceId: row.device_id,
        deviceLabel: row.device_label ?? "Web or API client",
        lastSeenAt: row.last_seen_at,
        amr: parseAmr(row.amr_json),
        stepUpActive: Boolean(row.step_up_until && Date.parse(row.step_up_until) > Date.now()),
        stepUpUntil: row.step_up_until,
      })),
    ),
  };
}

async function authorizeSessionDestruction(
  c: StaffContext,
  db: ReturnType<typeof tenantDb>,
  body: z.infer<typeof revokeBody>,
) {
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  if (hasActiveStepUp(sessionAuth)) return null;

  if (!(await incrementAuthLimit(db, "staff-session-step-up", principal.userId, 5, 60_000))) {
    throw new HTTPException(429, { message: "Wait a minute before trying again" });
  }

  const mfa = await db
    .statement(
      "SELECT secret_b32, verified, last_step FROM staff_mfa_factors WHERE org_id = :org AND user_id = ?",
      principal.userId,
    )
    .first<{ secret_b32: string; verified: number; last_step: number }>();

  if (mfa?.verified === 1) {
    if (!body.totpCode) {
      throw new HTTPException(403, { message: "MFA or step-up verification required" });
    }
    const opened = await openTotpSecretWithStatus(c.env, principal.orgId, principal.userId, mfa.secret_b32);
    const check = await verifyTotpCode(opened.secret, body.totpCode, Date.now(), mfa.last_step);
    if (!check.valid || check.matchedStep === null) {
      throw new HTTPException(403, { message: "Invalid or replayed authenticator code" });
    }
    const nextSecret = opened.needsReseal
      ? await sealTotpSecret(c.env, principal.orgId, principal.userId, opened.secret)
      : mfa.secret_b32;
    const bumped = await db
      .statement(
        `UPDATE staff_mfa_factors SET last_step = ?, secret_b32 = ?
         WHERE org_id = :org AND user_id = ? AND verified = 1 AND secret_b32 = ? AND last_step < ?`,
        check.matchedStep,
        nextSecret,
        principal.userId,
        mfa.secret_b32,
        check.matchedStep,
      )
      .run();
    if (bumped.meta.changes !== 1) {
      throw new HTTPException(403, { message: "Authenticator code already used" });
    }
    return null;
  }

  const account = await db
    .statement(
      "SELECT password_salt, password_hash FROM users WHERE org_id = :org AND id = ? AND clinic_id = ?",
      principal.userId,
      principal.clinicId,
    )
    .first<{ password_salt: string; password_hash: string }>();
  if (!body.password) {
    throw new HTTPException(400, { message: "Invalid submitted fields" });
  }
  const confirmed = await passwordHash(body.password, account?.password_salt ?? "missing-staff-account");
  if (!account || !equalHash(confirmed, account.password_hash)) {
    throw new HTTPException(403, { message: "Password confirmation failed" });
  }
  return account;
}

export const staffSessionRouter = new Hono<IntegrationContext>();

staffSessionRouter.get("/", staffAccess(...roles), async (c) => {
  const { sessions, limited } = await ownSessions(c);
  return c.json({
    sessions: sessions.map(
      ({ id, current, expiresAt, deviceId, deviceLabel, lastSeenAt, amr, stepUpActive, stepUpUntil }) => ({
        id,
        current,
        expiresAt,
        deviceId,
        deviceLabel,
        lastSeenAt,
        amr,
        stepUpActive,
        stepUpUntil,
      }),
    ),
    limited,
  });
});

staffSessionRouter.post("/revoke-all", staffAccess(...roles), async (c) => {
  const body = await staffBody(c.req.raw, revokeBody);
  const { principal, db } = await ownSessions(c);
  await authorizeSessionDestruction(c, db, body);
  const deletion = await db
    .statement("DELETE FROM sessions WHERE org_id = :org AND user_id = ?", principal.userId)
    .run();
  if (staffCookieOriginAllowed(c)) writeStaffCookie(c, "");
  return c.json({ revoked: deletion.meta.changes, loggedOut: true });
});

staffSessionRouter.post("/:id/revoke", staffAccess(...roles), async (c) => {
  const id = z.string().regex(referencePattern).safeParse(c.req.param("id"));
  if (!id.success) throw new HTTPException(404, { message: "Staff session unavailable" });
  const body = await staffBody(c.req.raw, revokeBody);
  const { current, principal, sessions, db } = await ownSessions(c);
  const target = sessions.find((session) => session.id === id.data && !session.current);
  if (!target) throw new HTTPException(404, { message: "Staff session unavailable" });
  const account = await authorizeSessionDestruction(c, db, body);

  const now = new Date().toISOString();
  const removal = account
    ? await db
        .statement(
          `DELETE FROM sessions WHERE org_id = :org AND user_id = ? AND token_hash = ? AND expires_at > ?
           AND EXISTS (SELECT 1 FROM sessions active JOIN users u ON u.org_id = active.org_id AND u.id = active.user_id
             WHERE active.org_id = sessions.org_id AND active.user_id = sessions.user_id
             AND active.token_hash = ? AND active.expires_at > ? AND u.clinic_id = ? AND u.password_hash = ? AND u.password_salt = ?)`,
          principal.userId,
          target.hash,
          now,
          current,
          now,
          principal.clinicId,
          account.password_hash,
          account.password_salt,
        )
        .run()
    : await db
        .statement(
          `DELETE FROM sessions WHERE org_id = :org AND user_id = ? AND token_hash = ? AND expires_at > ?
           AND EXISTS (SELECT 1 FROM sessions active WHERE active.org_id = sessions.org_id AND active.user_id = sessions.user_id
             AND active.token_hash = ? AND active.expires_at > ?)`,
          principal.userId,
          target.hash,
          now,
          current,
          now,
        )
        .run();
  if (removal.meta.changes !== 1) {
    throw new HTTPException(409, { message: "Session changed. Refresh before retrying." });
  }
  return c.json({ revoked: true });
});
