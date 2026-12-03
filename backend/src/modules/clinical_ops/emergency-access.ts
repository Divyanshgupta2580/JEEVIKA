import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { IntegrationContext } from "../../context";
import { tenantDb } from "../../database";
import { staffAccess, staffBody } from "../../staff-access";

const available = staffAccess("DOCTOR", "NURSE", "STAT_NURSE");
const justification = z.strictObject({
  reason: z.enum(["urgent-assessment", "immediate-handoff"]),
});
const leaseMilliseconds = 5 * 60 * 1000;
const notFound = () => new HTTPException(404, { message: "Emergency triage access unavailable" });

// A refusal recorded at initial anonymous urgent intake permits only a triage token.
// A later withdrawal of actual consent never qualifies.
const eligible = `e.status='emergency' AND EXISTS (
  SELECT 1 FROM consents c
  JOIN patients p ON p.org_id=c.org_id AND p.id=c.patient_id AND p.synthetic=1
  WHERE c.org_id=e.org_id AND c.encounter_id=e.id AND c.patient_id=e.patient_id AND c.purpose='care'
    AND (c.revoked_at IS NULL OR (c.revoked_at=c.granted_at AND EXISTS (
      SELECT 1 FROM kiosk_intakes k WHERE k.org_id=e.org_id AND k.clinic_id=e.clinic_id
        AND k.encounter_id=e.id AND k.identity_id IS NULL AND json_extract(k.consent_json,'$.care')=0
    )))
)`;

export const emergencyAccess = new Hono<IntegrationContext>();

emergencyAccess.post("/encounters/:id/emergency-access", available, async (c) => {
  const principal = c.get("principal");
  const encounterId = z.uuid().parse(c.req.param("id"));
  const { reason } = await staffBody(c.req.raw, justification);
  const now = Date.now();
  const at = new Date(now).toISOString();
  const expires = new Date(now + leaseMilliseconds).toISOString();
  const grant = await tenantDb({ db: c.env.DB, orgId: principal.orgId })
    .statement(
      `INSERT INTO emergency_access_grants(org_id,id,clinic_id,encounter_id,actor_id,reason,issued_at,expires_at)
       SELECT e.org_id,?,e.clinic_id,e.id,?,?,?,? FROM encounters e
       WHERE e.org_id=:org AND e.clinic_id=? AND e.id=? AND ${eligible}
       AND NOT EXISTS (
         SELECT 1 FROM emergency_access_grants g WHERE g.org_id=e.org_id AND g.clinic_id=e.clinic_id
           AND g.encounter_id=e.id AND g.actor_id=? AND g.revoked_at IS NULL AND g.expires_at>?
       )
       RETURNING id, expires_at AS expiresAt`,
      crypto.randomUUID(), principal.userId, reason, at, expires,
      principal.clinicId, encounterId, principal.userId, at,
    ).first<{ id: string; expiresAt: string }>();
  if (!grant) throw notFound();
  return c.json(grant, 201);
});

emergencyAccess.get("/encounters/:id/emergency-access/:grant", available, async (c) => {
  const principal = c.get("principal");
  const encounterId = z.uuid().parse(c.req.param("id"));
  const grant = z.uuid().parse(c.req.param("grant"));
  const at = new Date(Date.now()).toISOString();
  const result = await tenantDb({ db: c.env.DB, orgId: principal.orgId })
    .statement(
      `UPDATE emergency_access_grants SET last_access_at=?, access_count=access_count+1
       WHERE org_id=:org AND clinic_id=? AND encounter_id=? AND id=? AND actor_id=? AND revoked_at IS NULL AND expires_at>?
         AND EXISTS (
           SELECT 1 FROM encounters e WHERE e.org_id=emergency_access_grants.org_id
             AND e.clinic_id=emergency_access_grants.clinic_id AND e.id=emergency_access_grants.encounter_id
             AND ${eligible}
         )
       RETURNING encounter_id AS encounterId, expires_at AS expiresAt,
         (SELECT k.token_number FROM kiosk_intakes k
           WHERE k.org_id=emergency_access_grants.org_id AND k.clinic_id=emergency_access_grants.clinic_id
             AND k.encounter_id=emergency_access_grants.encounter_id) AS triageToken`,
      at, principal.clinicId, encounterId, grant, principal.userId, at,
    ).first<{ encounterId: string; expiresAt: string; triageToken: string | null }>();
  if (!result) throw notFound();
  return c.json({ ...result, purpose: "emergency-triage", status: "emergency" });
});
