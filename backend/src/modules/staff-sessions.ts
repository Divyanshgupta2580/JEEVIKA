import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { principalRoles } from "../../../packages/shared/roles";
import { incrementAuthLimit } from "../auth-rate";
import type { IntegrationContext } from "../context";
import { tenantDb } from "../database";
import { equalHash, passwordHash, tokenHash } from "../security";
import { staffAccess, staffBody } from "../staff-access";
import { staffCredential } from "../staff-cookie";

const roles = principalRoles.filter((role) => role !== "PATIENT");
const referencePattern = /^[0-9a-f]{64}$/;
const maximumSessions = 25;
type StaffContext = Context<IntegrationContext>;

async function ownSessions(c: StaffContext) {
  const principal = c.get("principal");
  const credential = staffCredential(c);
  if (!credential) throw new HTTPException(401, { message: "Staff session required" });
  const current = await tokenHash(credential.token);
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  const { results } = await db.statement(
    `SELECT token_hash,expires_at FROM sessions
      WHERE org_id=:org AND user_id=? AND expires_at>?
      ORDER BY (token_hash=?) DESC,expires_at DESC,token_hash LIMIT ?`,
    principal.userId, new Date().toISOString(), current, maximumSessions + 1,
  ).all<{ token_hash: string; expires_at: string }>();
  if (results[0]?.token_hash !== current) throw new HTTPException(401, { message: "Staff session expired or revoked" });
  return {
    current, principal, db, limited: results.length > maximumSessions,
    sessions: await Promise.all(results.slice(0, maximumSessions).map(async ({ token_hash, expires_at }) => ({
      id: await tokenHash(`staff-session-reference:${token_hash}`),
      hash: token_hash,
      expiresAt: expires_at,
      current: token_hash === current,
    }))),
  };
}

export const staffSessionRouter = new Hono<IntegrationContext>();
staffSessionRouter.get("/", staffAccess(...roles), async (c) => {
  const { sessions, limited } = await ownSessions(c);
  return c.json({ sessions: sessions.map(({ id, current, expiresAt }) => ({ id, current, expiresAt })), limited });
});

staffSessionRouter.post("/:id/revoke", staffAccess(...roles), async (c) => {
  const id = z.string().regex(referencePattern).safeParse(c.req.param("id"));
  if (!id.success) throw new HTTPException(404, { message: "Staff session unavailable" });
  const { password } = await staffBody(c.req.raw, z.strictObject({ password: z.string().min(1).max(200) }));
  const { current, principal, sessions, db } = await ownSessions(c);
  const target = sessions.find((session) => session.id === id.data && !session.current);
  if (!target) throw new HTTPException(404, { message: "Staff session unavailable" });
  if (!await incrementAuthLimit(db, "staff-session-step-up", principal.userId, 5, 60_000))
    throw new HTTPException(429, { message: "Wait a minute before trying again" });
  const account = await db.statement(
    "SELECT password_salt,password_hash FROM users WHERE org_id=:org AND id=? AND clinic_id=?",
    principal.userId, principal.clinicId,
  ).first<{ password_salt: string; password_hash: string }>();
  const confirmed = await passwordHash(password, account?.password_salt ?? "missing-staff-account");
  if (!account || !equalHash(confirmed, account.password_hash))
    throw new HTTPException(403, { message: "Password confirmation failed" });

  const now = new Date().toISOString();
  const removal = await db.statement(
    `DELETE FROM sessions WHERE org_id=:org AND user_id=? AND token_hash=? AND expires_at>?
     AND EXISTS (SELECT 1 FROM sessions active JOIN users u ON u.org_id=active.org_id AND u.id=active.user_id
       WHERE active.org_id=sessions.org_id AND active.user_id=sessions.user_id
       AND active.token_hash=? AND active.expires_at>? AND u.clinic_id=? AND u.password_hash=? AND u.password_salt=?)`,
    principal.userId, target.hash, now, current, now, principal.clinicId, account.password_hash, account.password_salt,
  ).run();
  if (removal.meta.changes !== 1) throw new HTTPException(409, { message: "Session changed. Refresh before retrying." });
  return c.json({ revoked: true });
});
