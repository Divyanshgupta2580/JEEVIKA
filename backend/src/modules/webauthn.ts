import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { principalRoles } from "../../../packages/shared/roles";
import {
  deriveDeviceMetadata,
  parseAmr,
  PRIVILEGED_STAFF_ROLES,
  resolveWebAuthnPolicy,
  STEP_UP_TTL_MS,
  toBase64Url,
  verifyWebAuthnAuthentication,
  verifyWebAuthnRegistration,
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

const b64u = z.string().min(8).max(4096).regex(/^[A-Za-z0-9_-]+$/);

const registerOptionsInput = z.strictObject({
  deviceLabel: z.string().trim().min(1).max(80).optional(),
  password: z.string().min(1).max(200).optional(),
});

const registerVerifyInput = z.strictObject({
  challengeId: z.uuid(),
  credentialId: b64u,
  clientDataJSON: b64u,
  attestationObject: b64u,
  deviceLabel: z.string().trim().min(1).max(80).default("Registered Passkey"),
  transports: z.array(z.string().max(32)).max(6).default(["internal"]),
});

const authOptionsInput = z.strictObject({
  orgId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  email: z.email().max(160),
});

const authVerifyInput = z.strictObject({
  orgId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  challengeId: z.uuid(),
  credentialId: b64u,
  clientDataJSON: b64u,
  authenticatorData: b64u,
  signature: b64u,
});

const stepUpVerifyInput = z.strictObject({
  challengeId: z.uuid(),
  credentialId: b64u,
  clientDataJSON: b64u,
  authenticatorData: b64u,
  signature: b64u,
});

type WebAuthnRow = {
  id: string;
  account_id: string;
  rp_id: string;
  origin: string;
  public_key_jwk: string;
  cose_alg: number;
  sign_count: number;
  device_label: string;
  transports_json: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

function randomChallenge() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export const webAuthnRouter = new Hono<IntegrationContext>();

webAuthnRouter.get("/capabilities", (c) => {
  const policy = resolveWebAuthnPolicy(c.req.raw, c.env);
  return c.json({
    supported: true,
    ...policy,
  });
});

webAuthnRouter.get("/credentials", staffAccess(...allStaffRoles), async (c) => {
  const principal = c.get("principal");
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  const { results } = await db
    .statement(
      `SELECT id, rp_id AS rpId, origin, cose_alg AS coseAlg, sign_count AS signCount,
        device_label AS deviceLabel, transports_json AS transportsJson,
        created_at AS createdAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt
       FROM webauthn_credentials
       WHERE org_id = :org AND account_kind = 'staff' AND account_id = ?
       ORDER BY created_at DESC`,
      principal.userId,
    )
    .all<{
      id: string;
      rpId: string;
      origin: string;
      coseAlg: number;
      signCount: number;
      deviceLabel: string;
      transportsJson: string;
      createdAt: string;
      lastUsedAt: string | null;
      revokedAt: string | null;
    }>();
  return c.json({
    credentials: results.map(({ transportsJson, ...rest }) => ({
      ...rest,
      transports: JSON.parse(transportsJson || "[]") as string[],
    })),
  });
});

webAuthnRouter.post("/register/options", staffAccess(...allStaffRoles), async (c: StaffContext) => {
  const policy = resolveWebAuthnPolicy(c.req.raw, c.env);
  if (!policy.registrationAllowed || !policy.expectedOrigin) {
    throw new HTTPException(403, {
      message: policy.reason ?? "Passkey enrollment requires a verified HTTPS origin",
    });
  }
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  if (!sessionAuth) throw new HTTPException(401, { message: "Staff session required" });
  const input = await staffBody(c.req.raw, registerOptionsInput);
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  if (!(await incrementAuthLimit(db, "webauthn-reg-opt", principal.userId, 5, 60_000))) {
    throw new HTTPException(429, { message: "Too many passkey requests" });
  }
  const user = await db
    .statement(
      `SELECT u.email, u.password_salt, u.password_hash, COALESCE(m.verified, 0) AS mfa_verified
       FROM users u
       LEFT JOIN staff_mfa_factors m ON m.org_id = u.org_id AND m.user_id = u.id
       WHERE u.org_id = :org AND u.id = ?`,
      principal.userId,
    )
    .first<{ email: string; password_salt: string; password_hash: string; mfa_verified: number }>();
  if (!user) throw new HTTPException(401, { message: "Staff account unavailable" });

  if (!hasActiveStepUp(sessionAuth)) {
    if (user.mfa_verified === 1) {
      throw new HTTPException(403, { message: "Complete MFA step-up before adding a passkey" });
    }
    if (!input.password) {
      throw new HTTPException(403, { message: "Confirm password or step-up before adding a passkey" });
    }
    const candidate = await passwordHash(input.password, user.password_salt);
    if (!equalHash(candidate, user.password_hash)) {
      throw new HTTPException(403, { message: "Password confirmation failed" });
    }
  }

  const existing = await db
    .statement(
      `SELECT id FROM webauthn_credentials
       WHERE org_id = :org AND account_kind = 'staff' AND account_id = ? AND revoked_at IS NULL`,
      principal.userId,
    )
    .all<{ id: string }>();

  const challenge = randomChallenge();
  const challengeId = crypto.randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
  await db
    .statement(
      `INSERT INTO auth_challenges
         (org_id, id, purpose, account_kind, account_id, challenge, rp_id, origin, expires_at, created_at)
       VALUES (:org, ?, 'webauthn_register', 'staff', ?, ?, ?, ?, ?, ?)`,
      challengeId,
      principal.userId,
      `${sessionAuth.tokenHash}:${challenge}`,
      policy.rpId,
      policy.expectedOrigin,
      expiresAt,
      now.toISOString(),
    )
    .run();

  return c.json({
    challengeId,
    expiresAt,
    options: {
      challenge,
      rp: { id: policy.rpId, name: policy.rpName },
      user: {
        id: toBase64Url(new TextEncoder().encode(`${principal.orgId}:${principal.userId}`)),
        name: user.email,
        displayName: user.email,
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
        { type: "public-key", alg: -8 },
      ],
      timeout: 60_000,
      attestation: "none",
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "required",
      },
      excludeCredentials: existing.results.map(({ id }) => ({ id, type: "public-key" })),
    },
  });
});

webAuthnRouter.post("/register/verify", staffAccess(...allStaffRoles), async (c: StaffContext) => {
  const policy = resolveWebAuthnPolicy(c.req.raw, c.env);
  if (!policy.registrationAllowed || !policy.expectedOrigin) {
    throw new HTTPException(403, {
      message: policy.reason ?? "Passkey enrollment requires a verified HTTPS origin",
    });
  }
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  if (!sessionAuth) throw new HTTPException(401, { message: "Staff session required" });
  const binding = `${sessionAuth.tokenHash}:`;
  const body = await staffBody(c.req.raw, registerVerifyInput);
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });

  const now = new Date();
  const nowIso = now.toISOString();
  const challengeRow = await db
    .statement(
      `SELECT challenge, rp_id, origin, expires_at, consumed_at FROM auth_challenges
       WHERE org_id = :org AND id = ? AND purpose = 'webauthn_register' AND account_kind = 'staff' AND account_id = ?`,
      body.challengeId,
      principal.userId,
    )
    .first<{
      challenge: string;
      rp_id: string;
      origin: string;
      expires_at: string;
      consumed_at: string | null;
    }>();
  if (
    !challengeRow ||
    !challengeRow.challenge.startsWith(binding) ||
    challengeRow.consumed_at !== null ||
    !(Date.parse(challengeRow.expires_at) > now.getTime()) ||
    challengeRow.rp_id !== policy.rpId ||
    challengeRow.origin !== policy.expectedOrigin
  ) {
    throw new HTTPException(400, { message: "Passkey registration challenge invalid or expired" });
  }

  let verified: Awaited<ReturnType<typeof verifyWebAuthnRegistration>>;
  try {
    verified = await verifyWebAuthnRegistration({
      rawId: body.credentialId,
      clientDataJSON: body.clientDataJSON,
      attestationObject: body.attestationObject,
      expectedChallenge: challengeRow.challenge.slice(binding.length),
      expectedOrigin: policy.expectedOrigin,
      expectedRpId: policy.rpId,
      requireUserVerification: true,
    });
  } catch (error) {
    throw new HTTPException(400, {
      message: error instanceof Error ? error.message : "Passkey attestation failed",
    });
  }

  const consumed = await db
    .statement(
      `UPDATE auth_challenges SET consumed_at = ?
       WHERE org_id = :org AND id = ? AND consumed_at IS NULL AND expires_at > ?`,
      nowIso,
      body.challengeId,
      nowIso,
    )
    .run();
  if (consumed.meta.changes !== 1) {
    throw new HTTPException(409, { message: "Registration challenge already used" });
  }

  const exists = await db
    .statement("SELECT 1 FROM webauthn_credentials WHERE org_id = :org AND id = ?", verified.credentialId)
    .first();
  if (exists) {
    throw new HTTPException(409, { message: "This passkey is already registered" });
  }

  const stepUpUntil = new Date(now.getTime() + STEP_UP_TTL_MS).toISOString();
  const writes = await db.batch([
    db.statement(
      `INSERT INTO webauthn_credentials
         (org_id, id, account_kind, account_id, rp_id, origin, public_key_jwk, cose_alg, sign_count, device_label, transports_json, created_at)
       SELECT org_id, ?, 'staff', user_id, ?, ?, ?, ?, ?, ?, ?, ? FROM sessions
       WHERE org_id = :org AND user_id = ? AND token_hash = ? AND expires_at > ?`,
      verified.credentialId,
      policy.rpId,
      policy.expectedOrigin,
      verified.publicKeyJwk,
      verified.coseAlg,
      verified.signCount,
      body.deviceLabel.slice(0, 80),
      JSON.stringify(body.transports),
      nowIso,
      principal.userId,
      sessionAuth.tokenHash,
      new Date().toISOString(),
    ),
    db.statement(
      `UPDATE sessions SET step_up_until = ?, last_seen_at = ?
       WHERE org_id = :org AND user_id = ? AND token_hash = ? AND changes() = 1`,
      stepUpUntil,
      nowIso,
      principal.userId,
      sessionAuth?.tokenHash ?? "",
    ),
  ]);
  if (writes[0]?.meta.changes !== 1) {
    throw new HTTPException(401, { message: "Staff session expired or revoked" });
  }

  return c.json({
    registered: true,
    credential: {
      id: verified.credentialId,
      rpId: policy.rpId,
      origin: policy.expectedOrigin,
      coseAlg: verified.coseAlg,
      deviceLabel: body.deviceLabel.slice(0, 80),
      createdAt: nowIso,
    },
    stepUpUntil,
  }, 201);
});

webAuthnRouter.post("/authenticate/options", async (c) => {
  if (isCrossSiteFetch(c.req.raw)) {
    throw new HTTPException(403, { message: "Cross-origin passkey request rejected" });
  }
  const policy = resolveWebAuthnPolicy(c.req.raw, c.env);
  if (!policy.originVerified || !policy.expectedOrigin) {
    throw new HTTPException(403, {
      message: policy.reason ?? "Passkey authentication requires a verified origin",
    });
  }
  const input = await staffBody(c.req.raw, authOptionsInput);
  const db = tenantDb({ db: c.env.DB, orgId: input.orgId });
  if (!(await incrementAuthLimit(db, "webauthn-auth-opt", input.email.toLowerCase(), 10, 60_000))) {
    throw new HTTPException(429, { message: "Too many authentication attempts; try again later" });
  }
  const user = await db
    .statement("SELECT id FROM users WHERE org_id = :org AND email = ?", input.email.toLowerCase())
    .first<{ id: string }>();
  if (!user) {
    throw new HTTPException(404, { message: "Passkey authentication unavailable for this account" });
  }
  const creds = await db
    .statement(
      `SELECT id, transports_json FROM webauthn_credentials
       WHERE org_id = :org AND account_kind = 'staff' AND account_id = ? AND rp_id = ? AND revoked_at IS NULL`,
      user.id,
      policy.rpId,
    )
    .all<{ id: string; transports_json: string }>();
  if (creds.results.length === 0) {
    throw new HTTPException(404, { message: "Passkey authentication unavailable for this account" });
  }

  const challenge = randomChallenge();
  const challengeId = crypto.randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
  await db
    .statement(
      `INSERT INTO auth_challenges
         (org_id, id, purpose, account_kind, account_id, challenge, rp_id, origin, expires_at, created_at)
       VALUES (:org, ?, 'webauthn_login', 'staff', ?, ?, ?, ?, ?, ?)`,
      challengeId,
      user.id,
      challenge,
      policy.rpId,
      policy.expectedOrigin,
      expiresAt,
      now.toISOString(),
    )
    .run();

  return c.json({
    challengeId,
    expiresAt,
    options: {
      challenge,
      rpId: policy.rpId,
      timeout: 60_000,
      userVerification: "required",
      allowCredentials: creds.results.map((cred) => ({
        id: cred.id,
        type: "public-key",
        transports: JSON.parse(cred.transports_json || "[]") as string[],
      })),
    },
  });
});

webAuthnRouter.post("/authenticate/verify", async (c) => {
  if (isCrossSiteFetch(c.req.raw) || !clinicalOriginAllowed(c.req.raw, c.env)) {
    throw new HTTPException(403, { message: "Cross-origin passkey request rejected" });
  }
  const browserSession = c.req.header("X-Jeevika-Session") === "cookie";
  if (browserSession && !staffCookieOriginAllowed(c)) {
    throw new HTTPException(403, { message: "Browser session origin is unavailable" });
  }
  const demoAuthEnabled =
    ["development", "test"].includes(c.env.ENVIRONMENT) || c.env.DEMO_MODE === "true";
  if (!demoAuthEnabled && c.env.ENVIRONMENT !== "staging") {
    // Passkey login uses verified PUBLIC_ORIGIN credentials when configured; only guard unconfigured production.
    if (!c.env.PUBLIC_ORIGIN) {
      throw new HTTPException(503, { message: "Production authentication is not configured" });
    }
  }
  const policy = resolveWebAuthnPolicy(c.req.raw, c.env);
  if (!policy.originVerified || !policy.expectedOrigin) {
    throw new HTTPException(403, {
      message: policy.reason ?? "Passkey authentication requires a verified origin",
    });
  }
  const input = await staffBody(c.req.raw, authVerifyInput);
  const db = tenantDb({ db: c.env.DB, orgId: input.orgId });
  if (!(await incrementAuthLimit(db, "webauthn-auth-verify", input.challengeId, 6, 60_000))) {
    throw new HTTPException(429, { message: "Too many passkey attempts" });
  }
  const now = new Date();
  const nowIso = now.toISOString();
  const challengeRow = await db
    .statement(
      `SELECT account_id, challenge, rp_id, origin, expires_at, consumed_at FROM auth_challenges
       WHERE org_id = :org AND id = ? AND purpose = 'webauthn_login' AND account_kind = 'staff'`,
      input.challengeId,
    )
    .first<{
      account_id: string;
      challenge: string;
      rp_id: string;
      origin: string;
      expires_at: string;
      consumed_at: string | null;
    }>();
  if (
    !challengeRow ||
    challengeRow.consumed_at !== null ||
    !(Date.parse(challengeRow.expires_at) > now.getTime()) ||
    challengeRow.rp_id !== policy.rpId ||
    challengeRow.origin !== policy.expectedOrigin
  ) {
    throw new HTTPException(401, { message: "Passkey challenge invalid or expired" });
  }

  const cred = await db
    .statement(
      `SELECT id, account_id, rp_id, origin, public_key_jwk, cose_alg, sign_count, device_label,
         transports_json, created_at, last_used_at, revoked_at
       FROM webauthn_credentials
       WHERE org_id = :org AND id = ? AND account_kind = 'staff' AND account_id = ? AND rp_id = ? AND revoked_at IS NULL`,
      input.credentialId,
      challengeRow.account_id,
      policy.rpId,
    )
    .first<WebAuthnRow>();
  if (!cred) {
    throw new HTTPException(401, { message: "Passkey credential revoked or unavailable" });
  }

  let authResult: { newSignCount: number };
  try {
    authResult = await verifyWebAuthnAuthentication({
      credentialId: cred.id,
      publicKeyJwk: cred.public_key_jwk,
      coseAlg: cred.cose_alg,
      storedSignCount: cred.sign_count,
      clientDataJSON: input.clientDataJSON,
      authenticatorData: input.authenticatorData,
      signature: input.signature,
      expectedChallenge: challengeRow.challenge,
      expectedOrigin: policy.expectedOrigin,
      expectedRpId: policy.rpId,
      requireUserVerification: true,
    });
  } catch (error) {
    throw new HTTPException(401, {
      message: error instanceof Error ? error.message : "Passkey verification failed",
    });
  }

  const writes = await db.batch([
    db.statement(
      `UPDATE auth_challenges SET consumed_at = ?
       WHERE org_id = :org AND id = ? AND consumed_at IS NULL AND expires_at > ?`,
      nowIso,
      input.challengeId,
      nowIso,
    ),
    db.statement(
      `UPDATE webauthn_credentials SET sign_count = ?, last_used_at = ?
       WHERE org_id = :org AND id = ? AND revoked_at IS NULL AND sign_count = ?
         AND changes() = 1`,
      authResult.newSignCount,
      nowIso,
      cred.id,
      cred.sign_count,
    ),
  ]);
  if (writes[0]?.meta.changes !== 1 || writes[1]?.meta.changes !== 1) {
    throw new HTTPException(401, { message: "Passkey challenge or counter replay rejected" });
  }

  const user = await db
    .statement(
      `SELECT u.id, u.clinic_id, COALESCE(r.role, u.role) AS role
       FROM users u
       LEFT JOIN staff_clinic_roles r ON r.org_id=u.org_id AND r.clinic_id=u.clinic_id AND r.user_id=u.id
         AND ((r.role='CLINIC_ADMIN' AND u.role='CASHIER') OR (r.role='STAT_NURSE' AND u.role='NURSE'))
       WHERE u.org_id = :org AND u.id = ?`,
      challengeRow.account_id,
    )
    .first<{ id: string; clinic_id: string; role: (typeof allStaffRoles)[number] }>();
  if (!user) throw new HTTPException(401, { message: "Staff account unavailable" });

  const token = `${input.orgId}.${newToken()}`;
  const expiresAt = new Date(now.getTime() + 3_600_000).toISOString();
  const stepUpUntil = new Date(now.getTime() + STEP_UP_TTL_MS).toISOString();
  const { deviceId, deviceLabel } = deriveDeviceMetadata(c.req.raw);
  const amr = ["passkey", "uv"];
  const issued = await db
    .statement(
      `INSERT INTO sessions (org_id, token_hash, user_id, expires_at, device_id, device_label, last_seen_at, amr_json, step_up_until)
       SELECT org_id, ?, account_id, ?, ?, ?, ?, ?, ? FROM webauthn_credentials
       WHERE org_id = :org AND id = ? AND account_id = ? AND account_kind = 'staff' AND revoked_at IS NULL`,
      await tokenHash(token),
      expiresAt,
      deviceId,
      `${deviceLabel} (${cred.device_label})`.slice(0, 80),
      nowIso,
      JSON.stringify(amr),
      stepUpUntil,
      cred.id,
      user.id,
    )
    .run();
  if (issued.meta.changes !== 1) {
    throw new HTTPException(401, { message: "Passkey credential revoked or unavailable" });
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

webAuthnRouter.post("/stepup/options", staffAccess(...allStaffRoles), async (c: StaffContext) => {
  const policy = resolveWebAuthnPolicy(c.req.raw, c.env);
  if (!policy.originVerified || !policy.expectedOrigin) {
    throw new HTTPException(403, {
      message: policy.reason ?? "Passkey step-up requires a verified origin",
    });
  }
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  if (!sessionAuth) throw new HTTPException(401, { message: "Staff session required" });
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  const creds = await db
    .statement(
      `SELECT id, transports_json FROM webauthn_credentials
       WHERE org_id = :org AND account_kind = 'staff' AND account_id = ? AND rp_id = ? AND revoked_at IS NULL`,
      principal.userId,
      policy.rpId,
    )
    .all<{ id: string; transports_json: string }>();
  if (creds.results.length === 0) {
    throw new HTTPException(404, { message: "No active passkeys enrolled on this account" });
  }
  const challenge = randomChallenge();
  const challengeId = crypto.randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
  await db
    .statement(
      `INSERT INTO auth_challenges
         (org_id, id, purpose, account_kind, account_id, challenge, rp_id, origin, expires_at, created_at)
       VALUES (:org, ?, 'webauthn_stepup', 'staff', ?, ?, ?, ?, ?, ?)`,
      challengeId,
      principal.userId,
      `${sessionAuth.tokenHash}:${challenge}`,
      policy.rpId,
      policy.expectedOrigin,
      expiresAt,
      now.toISOString(),
    )
    .run();

  return c.json({
    challengeId,
    expiresAt,
    options: {
      challenge,
      rpId: policy.rpId,
      timeout: 60_000,
      userVerification: "required",
      allowCredentials: creds.results.map((cred) => ({
        id: cred.id,
        type: "public-key",
        transports: JSON.parse(cred.transports_json || "[]") as string[],
      })),
    },
  });
});

webAuthnRouter.post("/stepup/verify", staffAccess(...allStaffRoles), async (c: StaffContext) => {
  const policy = resolveWebAuthnPolicy(c.req.raw, c.env);
  if (!policy.originVerified || !policy.expectedOrigin) {
    throw new HTTPException(403, {
      message: policy.reason ?? "Passkey step-up requires a verified origin",
    });
  }
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  if (!sessionAuth) throw new HTTPException(401, { message: "Staff session required" });
  const binding = `${sessionAuth.tokenHash}:`;
  const input = await staffBody(c.req.raw, stepUpVerifyInput);
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });

  const now = new Date();
  const nowIso = now.toISOString();
  const challengeRow = await db
    .statement(
      `SELECT challenge, rp_id, origin, expires_at, consumed_at FROM auth_challenges
       WHERE org_id = :org AND id = ? AND purpose = 'webauthn_stepup' AND account_kind = 'staff' AND account_id = ?`,
      input.challengeId,
      principal.userId,
    )
    .first<{
      challenge: string;
      rp_id: string;
      origin: string;
      expires_at: string;
      consumed_at: string | null;
    }>();
  if (
    !challengeRow ||
    !challengeRow.challenge.startsWith(binding) ||
    challengeRow.consumed_at !== null ||
    !(Date.parse(challengeRow.expires_at) > now.getTime()) ||
    challengeRow.rp_id !== policy.rpId ||
    challengeRow.origin !== policy.expectedOrigin
  ) {
    throw new HTTPException(401, { message: "Step-up challenge invalid or expired" });
  }

  const cred = await db
    .statement(
      `SELECT id, public_key_jwk, cose_alg, sign_count FROM webauthn_credentials
       WHERE org_id = :org AND id = ? AND account_kind = 'staff' AND account_id = ? AND rp_id = ? AND revoked_at IS NULL`,
      input.credentialId,
      principal.userId,
      policy.rpId,
    )
    .first<{ id: string; public_key_jwk: string; cose_alg: number; sign_count: number }>();
  if (!cred) {
    throw new HTTPException(401, { message: "Passkey credential unavailable" });
  }

  let authResult: { newSignCount: number };
  try {
    authResult = await verifyWebAuthnAuthentication({
      credentialId: cred.id,
      publicKeyJwk: cred.public_key_jwk,
      coseAlg: cred.cose_alg,
      storedSignCount: cred.sign_count,
      clientDataJSON: input.clientDataJSON,
      authenticatorData: input.authenticatorData,
      signature: input.signature,
      expectedChallenge: challengeRow.challenge.slice(binding.length),
      expectedOrigin: policy.expectedOrigin,
      expectedRpId: policy.rpId,
      requireUserVerification: true,
    });
  } catch (error) {
    throw new HTTPException(401, {
      message: error instanceof Error ? error.message : "Passkey step-up failed",
    });
  }

  const stepUpUntil = new Date(now.getTime() + STEP_UP_TTL_MS).toISOString();
  const nextAmr = [...new Set([...(sessionAuth?.amr ?? ["pwd"]), "passkey", "uv"])];
  const consumed = await db.statement(
    `UPDATE auth_challenges SET consumed_at = ?
     WHERE org_id=:org AND id=? AND consumed_at IS NULL AND expires_at>?`,
    nowIso, input.challengeId, nowIso,
  ).run();
  if (consumed.meta.changes !== 1)
    throw new HTTPException(401, { message: "Step-up challenge already used" });
  const credential = await db.statement(
    `UPDATE webauthn_credentials SET sign_count=?,last_used_at=?
     WHERE org_id=:org AND id=? AND revoked_at IS NULL AND sign_count=?`,
    authResult.newSignCount, nowIso, cred.id, cred.sign_count,
  ).run();
  if (credential.meta.changes !== 1)
    throw new HTTPException(401, { message: "Step-up credential changed" });
  const activated = await db.statement(
    `UPDATE sessions SET step_up_until=?,last_seen_at=?,amr_json=?
     WHERE org_id=:org AND user_id=? AND token_hash=? AND expires_at>?
       AND EXISTS (SELECT 1 FROM webauthn_credentials w WHERE w.org_id=sessions.org_id
         AND w.id=? AND w.account_kind='staff' AND w.account_id=sessions.user_id AND w.revoked_at IS NULL)`,
    stepUpUntil, nowIso, JSON.stringify(nextAmr), principal.userId, sessionAuth.tokenHash, nowIso, cred.id,
  ).run();
  if (activated.meta.changes !== 1)
    throw new HTTPException(401, { message: "Step-up session or credential changed" });

  return c.json({ stepUpUntil, amr: parseAmr(JSON.stringify(nextAmr)) });
});

webAuthnRouter.post("/credentials/:id/revoke", staffAccess(...allStaffRoles), async (c: StaffContext) => {
  const parsedId = b64u.safeParse(c.req.param("id"));
  if (!parsedId.success) {
    throw new HTTPException(404, { message: "Passkey credential unavailable" });
  }
  const credentialId = parsedId.data;
  const principal = c.get("principal");
  const sessionAuth = c.get("staffSessionAuth");
  if (!hasActiveStepUp(sessionAuth)) {
    throw new HTTPException(403, { message: "Complete step-up authentication before revoking a passkey" });
  }
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  if (c.env.ENFORCE_PRIVILEGED_MFA === "true" && PRIVILEGED_STAFF_ROLES.has(principal.role)) {
    const [otherPasskeys, totpFactor] = await Promise.all([
      db
        .statement(
          `SELECT COUNT(*) AS count FROM webauthn_credentials
           WHERE org_id = :org AND account_kind = 'staff' AND account_id = ? AND id <> ? AND revoked_at IS NULL`,
          principal.userId,
          credentialId,
        )
        .first<{ count: number }>(),
      db
        .statement(
          "SELECT verified FROM staff_mfa_factors WHERE org_id = :org AND user_id = ?",
          principal.userId,
        )
        .first<{ verified: number }>(),
    ]);
    if ((otherPasskeys?.count ?? 0) === 0 && totpFactor?.verified !== 1) {
      throw new HTTPException(403, {
        message: "Privileged accounts cannot revoke their sole MFA factor while privileged MFA is enforced",
      });
    }
  }
  const nowIso = new Date().toISOString();
  const res = await db
    .statement(
      `UPDATE webauthn_credentials SET revoked_at = ?
       WHERE org_id = :org AND id = ? AND account_kind = 'staff' AND account_id = ? AND revoked_at IS NULL`,
      nowIso,
      credentialId,
      principal.userId,
    )
    .run();
  if (res.meta.changes !== 1) {
    throw new HTTPException(404, { message: "Passkey credential unavailable" });
  }
  await db
    .statement(
      `DELETE FROM sessions WHERE org_id = :org AND user_id = ? AND token_hash <> ?`,
      principal.userId,
      sessionAuth?.tokenHash ?? "",
    )
    .run();
  return c.json({ revoked: true });
});
