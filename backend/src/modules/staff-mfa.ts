import { openTotpSecret, openTotpSecretWithStatus, sealTotpSecret } from "../totp-storage";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { principalRoles } from "../../../packages/shared/roles";
import {
  buildOtpAuthUri,
  deriveDeviceMetadata,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  PRIVILEGED_STAFF_ROLES,
  STEP_UP_TTL_MS,
  verifyTotpCode,
} from "../auth-crypto";
import { incrementAuthLimit } from "../auth-rate";
import type { IntegrationContext } from "../context";
import { tenantDb } from "../database";
import { equalHash, newToken, passwordHash, tokenHash } from "../security";
import { staffAccess, staffBody } from "../staff-access";
import { isCrossSiteFetch, staffCookieOriginAllowed, writeStaffCookie } from "../staff-cookie";
import {
  clinicalOriginAllowed,
  effectiveStaffRole,
  hasActiveStepUp,
} from "../staff-session";

const allStaffRoles = principalRoles.filter((role) => role !== "PATIENT");
type StaffContext = Context<IntegrationContext>;

const enrollInput = z.strictObject({
  password: z.string().min(1).max(200).optional(),
});

const codeInput = z.strictObject({
  code: z.string().trim().regex(/^\d{6}$/),
});

const verifyLoginInput = z.strictObject({
  orgId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  challengeId: z.uuid(),
  code: z.string().trim().min(6).max(32),
});

const disableInput = z.strictObject({
  totpCode: z.string().trim().min(6).max(32).optional(),
});

const stepUpInput = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("totp"), code: z.string().trim().regex(/^\d{6}$/) }),
  z.strictObject({ method: z.literal("recovery"), code: z.string().trim().min(8).max(32) }),
  z.strictObject({ method: z.literal("password"), password: z.string().min(1).max(200) }),
]);

type MfaFactorRow = {
  method: string;
  secret_b32: string;
  verified: number;
  last_step: number;
  recovery_hashes_json: string;
};

async function consumeRecoveryCode(
  db: ReturnType<typeof tenantDb>,
  userId: string,
  factor: MfaFactorRow,
  rawCode: string,
): Promise<boolean> {
  const normalized = normalizeRecoveryCode(rawCode);
  if (normalized.length < 8) return false;
  const candidateDigest = await tokenHash(`mfa-recovery:${normalized}`);
  const stored = JSON.parse(factor.recovery_hashes_json || "[]") as string[];
  const idx = stored.findIndex((entry) => equalHash(entry, candidateDigest));
  if (idx < 0) return false;
  const remaining = stored.filter((_, i) => i !== idx);
  const res = await db
    .statement(
      `UPDATE staff_mfa_factors SET recovery_hashes_json = ?
       WHERE org_id = :org AND user_id = ? AND verified = 1 AND secret_b32 = ? AND recovery_hashes_json = ?`,
      JSON.stringify(remaining),
      userId,
      factor.secret_b32,
      factor.recovery_hashes_json,
    )
    .run();
  return res.meta.changes === 1;
}

export const staffMfaRouter = new Hono<IntegrationContext>();

staffMfaRouter.get("/mfa/status", staffAccess(...allStaffRoles), async (c) => {
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  const [factor, passkeyRow] = await Promise.all([
    db
      .statement(
        `SELECT method, verified, recovery_hashes_json
         FROM staff_mfa_factors WHERE org_id = :org AND user_id = ?`,
        principal.userId,
      )
      .first<{ method: string; verified: number; recovery_hashes_json: string }>(),
    db
      .statement(
        `SELECT COUNT(*) AS count FROM webauthn_credentials
         WHERE org_id = :org AND account_kind = 'staff' AND account_id = ? AND revoked_at IS NULL`,
        principal.userId,
      )
      .first<{ count: number }>(),
  ]);
  const hashes = factor
    ? (JSON.parse(factor.recovery_hashes_json || "[]") as string[])
    : [];
  const privilegedRole = PRIVILEGED_STAFF_ROLES.has(principal.role);
  return c.json({
    enrolled: Boolean(factor),
    verified: factor?.verified === 1,
    method: factor?.method ?? null,
    privilegedRole,
    mfaRequiredForPrivilege:
      privilegedRole && (c.env.ENFORCE_PRIVILEGED_MFA === "true" || factor?.verified === 1),
    recoveryRemainingCount: hashes.length,
    passkeyCount: passkeyRow?.count ?? 0,
    stepUpActive: hasActiveStepUp(sessionAuth),
    stepUpUntil: sessionAuth?.stepUpUntil ?? null,
    amr: sessionAuth?.amr ?? ["pwd"],
  });
});

staffMfaRouter.post("/mfa/totp/enroll", staffAccess(...allStaffRoles), async (c: StaffContext) => {
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  const body = await staffBody(c.req.raw, enrollInput);
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  if (!(await incrementAuthLimit(db, "staff-mfa-enroll", principal.userId, 5, 60_000))) {
    throw new HTTPException(429, { message: "Too many MFA setup attempts" });
  }
  const existing = await db
    .statement(
      "SELECT verified FROM staff_mfa_factors WHERE org_id = :org AND user_id = ?",
      principal.userId,
    )
    .first<{ verified: number }>();
  if (existing?.verified === 1) {
    throw new HTTPException(409, { message: "MFA is already active for this account" });
  }
  const user = await db
    .statement(
      "SELECT email, password_salt, password_hash FROM users WHERE org_id = :org AND id = ?",
      principal.userId,
    )
    .first<{ email: string; password_salt: string; password_hash: string }>();
  if (!user) throw new HTTPException(401, { message: "Staff account unavailable" });
  if (!hasActiveStepUp(sessionAuth)) {
    if (!body.password) {
      throw new HTTPException(403, { message: "Password or recent step-up verification required" });
    }
    const candidate = await passwordHash(body.password, user.password_salt);
    if (!equalHash(candidate, user.password_hash)) {
      throw new HTTPException(403, { message: "Password confirmation failed" });
    }
  }
  const secret = generateTotpSecret();
  const storedSecret = await sealTotpSecret(c.env, principal.orgId, principal.userId, secret);
  const recoveryCodes = generateRecoveryCodes(8);
  const recoveryHashes = await Promise.all(
    recoveryCodes.map((code) => tokenHash(`mfa-recovery:${normalizeRecoveryCode(code)}`)),
  );
  const now = new Date().toISOString();
  const enrolled = await db
    .statement(
      `INSERT INTO staff_mfa_factors
         (org_id, user_id, method, secret_b32, verified, last_step, recovery_hashes_json, created_at, verified_at)
       VALUES (:org, ?, 'totp', ?, 0, -1, ?, ?, NULL)
       ON CONFLICT(org_id, user_id) DO UPDATE SET
         secret_b32 = excluded.secret_b32,
         verified = 0,
         last_step = -1,
         recovery_hashes_json = excluded.recovery_hashes_json,
         created_at = excluded.created_at,
         verified_at = NULL
       WHERE staff_mfa_factors.verified = 0`,
      principal.userId,
      storedSecret,
      JSON.stringify(recoveryHashes),
      now,
    )
    .run();
  if (enrolled.meta.changes !== 1) throw new HTTPException(409, { message: "MFA enrollment changed" });

  return c.json({
    method: "totp",
    secret,
    otpauthUri: buildOtpAuthUri(principal.orgId, user.email, secret),
    recoveryCodes,
  });
});

staffMfaRouter.post("/mfa/totp/confirm", staffAccess(...allStaffRoles), async (c: StaffContext) => {
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  const { code } = await staffBody(c.req.raw, codeInput);
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  if (!(await incrementAuthLimit(db, "staff-mfa-confirm", principal.userId, 5, 60_000))) {
    throw new HTTPException(429, { message: "Too many confirmation attempts" });
  }
  const factor = await db
    .statement(
      `SELECT method, secret_b32, verified, last_step, recovery_hashes_json
       FROM staff_mfa_factors WHERE org_id = :org AND user_id = ?`,
      principal.userId,
    )
    .first<MfaFactorRow>();
  if (!factor || factor.verified === 1) {
    throw new HTTPException(409, { message: "No pending MFA enrollment to confirm" });
  }
  const opened = await openTotpSecretWithStatus(c.env, principal.orgId, principal.userId, factor.secret_b32);
  const check = await verifyTotpCode(opened.secret, code, Date.now(), factor.last_step);
  if (!check.valid || check.matchedStep === null) {
    throw new HTTPException(403, { message: "Invalid or replayed authenticator code" });
  }
  const activeSecret = opened.needsReseal
    ? await sealTotpSecret(c.env, principal.orgId, principal.userId, opened.secret)
    : factor.secret_b32;
  const now = new Date();
  const stepUpUntil = new Date(now.getTime() + STEP_UP_TTL_MS).toISOString();
  const currentHash = sessionAuth?.tokenHash ?? "";
  const writes = await db.batch([
    db.statement(
      `UPDATE staff_mfa_factors SET verified = 1, last_step = ?, verified_at = ?, secret_b32 = ?
       WHERE org_id = :org AND user_id = ? AND verified = 0 AND secret_b32 = ?
         AND EXISTS (SELECT 1 FROM sessions
           WHERE sessions.org_id = staff_mfa_factors.org_id
             AND sessions.user_id = staff_mfa_factors.user_id AND token_hash = ? AND expires_at > ?)`,
      check.matchedStep,
      now.toISOString(),
      activeSecret,
      principal.userId,
      factor.secret_b32,
      currentHash,
      now.toISOString(),
    ),
    db.statement(
      `UPDATE sessions SET amr_json = '["pwd","totp"]', step_up_until = ?, last_seen_at = ?
       WHERE org_id = :org AND user_id = ? AND token_hash = ? AND expires_at > ?
         AND changes() = 1`,
      stepUpUntil,
      now.toISOString(),
      principal.userId,
      currentHash,
      now.toISOString(),
    ),
    db.statement(
      `DELETE FROM sessions WHERE org_id = :org AND user_id = ? AND token_hash <> ?
         AND changes() = 1`,
      principal.userId,
      currentHash,
    ),
  ]);
  if (writes[0]?.meta.changes !== 1) {
    throw new HTTPException(409, { message: "MFA enrollment changed; retry confirmation" });
  }
  return c.json({
    verified: true,
    stepUpUntil,
    amr: ["pwd", "totp"],
  });
});

staffMfaRouter.post("/mfa/verify", async (c) => {
  if (isCrossSiteFetch(c.req.raw) || !clinicalOriginAllowed(c.req.raw, c.env)) {
    throw new HTTPException(403, { message: "Cross-origin MFA verification rejected" });
  }
  const browserSession = c.req.header("X-Jeevika-Session") === "cookie";
  if (browserSession && !staffCookieOriginAllowed(c)) {
    throw new HTTPException(403, { message: "Browser session origin is unavailable" });
  }
  const input = await staffBody(c.req.raw, verifyLoginInput);
  const db = tenantDb({ db: c.env.DB, orgId: input.orgId });
  if (!(await incrementAuthLimit(db, "staff-mfa-login", input.challengeId, 6, 60_000))) {
    throw new HTTPException(429, { message: "Too many MFA attempts; wait a minute" });
  }
  const now = new Date();
  const nowIso = now.toISOString();
  const challenge = await db
    .statement(
      `SELECT account_id, expires_at, consumed_at FROM auth_challenges
       WHERE org_id = :org AND id = ? AND purpose = 'mfa_login' AND account_kind = 'staff'`,
      input.challengeId,
    )
    .first<{ account_id: string; expires_at: string; consumed_at: string | null }>();
  if (!challenge || challenge.consumed_at !== null || !(Date.parse(challenge.expires_at) > now.getTime())) {
    throw new HTTPException(401, { message: "MFA challenge invalid or expired" });
  }
  if (!(await incrementAuthLimit(db, "staff-mfa-user", challenge.account_id, 10, 60_000))) {
    throw new HTTPException(429, { message: "Too many MFA attempts; wait a minute" });
  }
  const factor = await db
    .statement(
      `SELECT method, secret_b32, verified, last_step, recovery_hashes_json
       FROM staff_mfa_factors WHERE org_id = :org AND user_id = ? AND verified = 1`,
      challenge.account_id,
    )
    .first<MfaFactorRow>();
  if (!factor) {
    throw new HTTPException(401, { message: "MFA factor unavailable" });
  }

  let usedMethod: "totp" | "recovery" | null = null;
  let activeFactorValue = factor.secret_b32;
  if (/^\d{6}$/.test(input.code)) {
    const opened = await openTotpSecretWithStatus(c.env, input.orgId, challenge.account_id, factor.secret_b32);
    const totp = await verifyTotpCode(opened.secret, input.code, now.getTime(), factor.last_step);
    if (totp.valid && totp.matchedStep !== null) {
      const nextSecret = opened.needsReseal
        ? await sealTotpSecret(c.env, input.orgId, challenge.account_id, opened.secret)
        : factor.secret_b32;
      const updated = await db
        .statement(
          `UPDATE staff_mfa_factors SET last_step = ?, secret_b32 = ?
           WHERE org_id = :org AND user_id = ? AND verified = 1 AND secret_b32 = ? AND last_step < ?`,
          totp.matchedStep,
          nextSecret,
          challenge.account_id,
          factor.secret_b32,
          totp.matchedStep,
        )
        .run();
      if (updated.meta.changes === 1) {
        usedMethod = "totp";
        activeFactorValue = nextSecret;
      }
    }
  } else if (await consumeRecoveryCode(db, challenge.account_id, factor, input.code)) {
    usedMethod = "recovery";
  }

  if (!usedMethod) {
    throw new HTTPException(401, { message: "Invalid or already used MFA code" });
  }

  const consumed = await db
    .statement(
      `UPDATE auth_challenges SET consumed_at = ?
       WHERE org_id = :org AND id = ? AND purpose = 'mfa_login' AND consumed_at IS NULL AND expires_at > ?`,
      nowIso,
      input.challengeId,
      nowIso,
    )
    .run();
  if (consumed.meta.changes !== 1) {
    throw new HTTPException(401, { message: "MFA challenge already consumed" });
  }

  const user = await db
    .statement(
      `SELECT u.id, u.clinic_id, COALESCE(r.role, u.role) AS role
       FROM users u
       LEFT JOIN staff_clinic_roles r ON r.org_id=u.org_id AND r.clinic_id=u.clinic_id AND r.user_id=u.id
         AND ((r.role='CLINIC_ADMIN' AND u.role='CASHIER') OR (r.role='STAT_NURSE' AND u.role='NURSE'))
       WHERE u.org_id = :org AND u.id = ?`,
      challenge.account_id,
    )
    .first<{ id: string; clinic_id: string; role: (typeof allStaffRoles)[number] }>();
  if (!user) throw new HTTPException(401, { message: "Staff account unavailable" });

  const token = `${input.orgId}.${newToken()}`;
  const expiresAt = new Date(now.getTime() + 3_600_000).toISOString();
  const stepUpUntil = new Date(now.getTime() + STEP_UP_TTL_MS).toISOString();
  const { deviceId, deviceLabel } = deriveDeviceMetadata(c.req.raw);
  const amr = ["pwd", usedMethod];
  const issued = await db
    .statement(
      `INSERT INTO sessions (org_id, token_hash, user_id, expires_at, device_id, device_label, last_seen_at, amr_json, step_up_until)
       SELECT org_id, ?, user_id, ?, ?, ?, ?, ?, ? FROM staff_mfa_factors
       WHERE org_id = :org AND user_id = ? AND verified = 1 AND secret_b32 = ?`,
      await tokenHash(token),
      expiresAt,
      deviceId,
      deviceLabel,
      nowIso,
      JSON.stringify(amr),
      stepUpUntil,
      user.id,
      activeFactorValue,
    )
    .run();
  if (issued.meta.changes !== 1) {
    throw new HTTPException(401, { message: "MFA factor unavailable" });
  }

  if (browserSession) writeStaffCookie(c, token, new Date(expiresAt));
  return c.json({
    ...(browserSession ? {} : { token }),
    expiresAt,
    principal: {
      orgId: input.orgId,
      userId: user.id,
      clinicId: user.clinic_id,
      role: effectiveStaffRole(c.env, input.orgId, user.id, user.role),
    },
    amr,
    stepUpUntil,
  });
});

staffMfaRouter.post("/mfa/disable", staffAccess(...allStaffRoles), async (c: StaffContext) => {
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  const body = await staffBody(c.req.raw, disableInput);
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  if (!(await incrementAuthLimit(db, "staff-mfa-disable", principal.userId, 5, 60_000))) {
    throw new HTTPException(429, { message: "Too many MFA requests" });
  }
  const factor = await db
    .statement(
      `SELECT method, secret_b32, verified, last_step, recovery_hashes_json
       FROM staff_mfa_factors WHERE org_id = :org AND user_id = ?`,
      principal.userId,
    )
    .first<MfaFactorRow>();
  if (!factor) throw new HTTPException(404, { message: "MFA is not configured" });

  if (c.env.ENFORCE_PRIVILEGED_MFA === "true" && PRIVILEGED_STAFF_ROLES.has(principal.role)) {
    const passkeys = await db
      .statement(
        `SELECT COUNT(*) AS count FROM webauthn_credentials
         WHERE org_id = :org AND account_kind = 'staff' AND account_id = ? AND revoked_at IS NULL`,
        principal.userId,
      )
      .first<{ count: number }>();
    if ((passkeys?.count ?? 0) === 0) {
      throw new HTTPException(403, {
        message: "Privileged accounts cannot disable MFA without an active passkey while privileged MFA is enforced",
      });
    }
  }

  if (!hasActiveStepUp(sessionAuth)) {
    if (!body.totpCode) {
      throw new HTTPException(403, { message: "Fresh MFA step-up verification required" });
    }
    let ok = false;
    if (/^\d{6}$/.test(body.totpCode)) {
      const check = await verifyTotpCode(await openTotpSecret(c.env, principal.orgId, principal.userId, factor.secret_b32), body.totpCode, Date.now(), factor.last_step);
      ok = check.valid;
    } else {
      ok = await consumeRecoveryCode(db, principal.userId, factor, body.totpCode);
    }
    if (!ok) throw new HTTPException(403, { message: "Invalid MFA verification code" });
  }

  await db
    .statement("DELETE FROM staff_mfa_factors WHERE org_id = :org AND user_id = ?", principal.userId)
    .run();
  if (staffCookieOriginAllowed(c)) writeStaffCookie(c, "");
  return c.json({ disabled: true, reauthRequired: factor.verified === 1 });
});

staffMfaRouter.post("/step-up", staffAccess(...allStaffRoles), async (c: StaffContext) => {
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  const input = await staffBody(c.req.raw, stepUpInput);
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  if (!(await incrementAuthLimit(db, "staff-step-up", principal.userId, 5, 60_000))) {
    throw new HTTPException(429, { message: "Too many step-up attempts; wait a minute" });
  }
  const factor = await db
    .statement(
      `SELECT method, secret_b32, verified, last_step, recovery_hashes_json
       FROM staff_mfa_factors WHERE org_id = :org AND user_id = ?`,
      principal.userId,
    )
    .first<MfaFactorRow>();

  const amrSet = new Set(sessionAuth?.amr ?? ["pwd"]);
  if (input.method === "password") {
    if (factor?.verified === 1) {
      throw new HTTPException(403, {
        message: "Use MFA or a passkey for step-up authentication",
      });
    }
    const account = await db
      .statement(
        "SELECT password_salt, password_hash FROM users WHERE org_id = :org AND id = ? AND clinic_id = ?",
        principal.userId,
        principal.clinicId,
      )
      .first<{ password_salt: string; password_hash: string }>();
    const candidate = await passwordHash(input.password, account?.password_salt ?? "missing-staff-account");
    if (!account || !equalHash(candidate, account.password_hash)) {
      throw new HTTPException(403, { message: "Password confirmation failed" });
    }
  } else if (input.method === "totp") {
    if (!factor || factor.verified !== 1) {
      throw new HTTPException(403, { message: "TOTP factor is not active on this account" });
    }
    const opened = await openTotpSecretWithStatus(c.env, principal.orgId, principal.userId, factor.secret_b32);
    const check = await verifyTotpCode(opened.secret, input.code, Date.now(), factor.last_step);
    if (!check.valid || check.matchedStep === null) {
      throw new HTTPException(403, { message: "Invalid or replayed authenticator code" });
    }
    const nextSecret = opened.needsReseal
      ? await sealTotpSecret(c.env, principal.orgId, principal.userId, opened.secret)
      : factor.secret_b32;
    const updated = await db
      .statement(
        `UPDATE staff_mfa_factors SET last_step = ?, secret_b32 = ?
         WHERE org_id = :org AND user_id = ? AND verified = 1 AND secret_b32 = ? AND last_step < ?`,
        check.matchedStep,
        nextSecret,
        principal.userId,
        factor.secret_b32,
        check.matchedStep,
      )
      .run();
    if (updated.meta.changes !== 1) {
      throw new HTTPException(403, { message: "Authenticator code already used" });
    }
    amrSet.add("totp");
  } else {
    if (!factor || factor.verified !== 1) {
      throw new HTTPException(403, { message: "Recovery MFA is not active on this account" });
    }
    if (!(await consumeRecoveryCode(db, principal.userId, factor, input.code))) {
      throw new HTTPException(403, { message: "Invalid or already used recovery code" });
    }
    amrSet.add("recovery");
  }

  const now = new Date();
  const stepUpUntil = new Date(now.getTime() + STEP_UP_TTL_MS).toISOString();
  const nextAmr = [...amrSet];
  const res = await db
    .statement(
      `UPDATE sessions SET step_up_until = ?, last_seen_at = ?, amr_json = ?
       WHERE org_id = :org AND user_id = ? AND token_hash = ? AND expires_at > ?`,
      stepUpUntil,
      now.toISOString(),
      JSON.stringify(nextAmr),
      principal.userId,
      sessionAuth?.tokenHash ?? "",
      now.toISOString(),
    )
    .run();
  if (res.meta.changes !== 1) {
    throw new HTTPException(401, { message: "Staff session expired or revoked" });
  }
  return c.json({ stepUpUntil, amr: nextAmr });
});
