import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { IntegrationContext } from "../../context";
import { tenantDb } from "../../database";
import { staffAccess, staffBody } from "../../staff-access";

export const wardTransfers = new Hono<IntegrationContext>();
const clinical = staffAccess("DOCTOR", "NURSE");
const billing = staffAccess("HOSPITAL_ADMIN", "CLINIC_ADMIN");
const locationId = z.string().min(1).max(80);

wardTransfers.post("/locations/:id/maintenance", clinical, async (c) => {
  const p = c.get("principal");
  const { enabled } = await staffBody(c.req.raw, z.strictObject({ enabled: z.boolean() }));
  const location = await tenantDb({ db: c.env.DB, orgId: p.orgId }).statement(
    `UPDATE care_locations AS l SET state=?
     WHERE l.org_id=:org AND l.clinic_id=? AND l.id=? AND l.kind='bed' AND l.state=?
       AND NOT EXISTS (SELECT 1 FROM care_admissions a WHERE a.org_id=l.org_id AND a.clinic_id=l.clinic_id
         AND a.location_id=l.id AND a.discharged_at IS NULL)
     RETURNING id`,
    enabled ? "maintenance" : "available", p.clinicId, c.req.param("id"),
    enabled ? "available" : "maintenance",
  ).first();
  if (!location) throw new HTTPException(409, { message: "Bed is occupied or its status has changed" });
  return c.json(location);
});

wardTransfers.post("/admissions/:id/transfer", clinical, async (c) => {
  const p = c.get("principal");
  const { fromLocationId, toLocationId } = await staffBody(c.req.raw, z.strictObject({
    fromLocationId: locationId, toLocationId: locationId,
  }).refine((data) => data.fromLocationId !== data.toLocationId));
  const admission = z.uuid().parse(c.req.param("id"));
  const id = crypto.randomUUID();
  try {
    await tenantDb({ db: c.env.DB, orgId: p.orgId }).statement(
      `INSERT INTO care_bed_transfers(org_id,clinic_id,id,admission_id,from_location_id,to_location_id,actor_id,transferred_at)
       VALUES(:org,?,?,?,?,?,?,?)`,
      p.clinicId, id, admission, fromLocationId, toLocationId, p.userId, new Date().toISOString(),
    ).run();
  } catch (error) {
    if (error instanceof Error && /BED_TRANSFER_UNAVAILABLE|UNIQUE constraint failed|FOREIGN KEY constraint failed/.test(error.message)) {
      throw new HTTPException(409, { message: "Transfer unavailable. Check consent, bed availability and active Code Blue alerts." });
    }
    throw error;
  }
  return c.json({ id, locationId: toLocationId }, 201);
});

wardTransfers.get("/billing", billing, async (c) => {
  const p = c.get("principal");
  const { results } = await tenantDb({ db: c.env.DB, orgId: p.orgId }).statement(
    `SELECT a.id AS admissionId,l.room,l.label,a.discharged_at AS dischargedAt,
       b.amount_paise AS amountPaise,b.journal_id AS journalId
     FROM care_admissions a JOIN care_locations l
       ON l.org_id=a.org_id AND l.clinic_id=a.clinic_id AND l.id=a.location_id AND l.kind='bed'
     LEFT JOIN ward_room_bills b ON b.org_id=a.org_id AND b.clinic_id=a.clinic_id AND b.admission_id=a.id
     WHERE a.org_id=:org AND a.clinic_id=? AND a.discharged_at IS NOT NULL
     ORDER BY b.journal_id IS NOT NULL,a.discharged_at DESC,a.id LIMIT 100`,
    p.clinicId,
  ).all();
  return c.json({ items: results });
});

wardTransfers.post("/admissions/:id/billing", billing, async (c) => {
  const p = c.get("principal");
  const admission = z.uuid().parse(c.req.param("id"));
  const { amountPaise } = await staffBody(c.req.raw, z.strictObject({
    amountPaise: z.number().int().positive().max(100_000_000),
  }));
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const journalId = crypto.randomUUID();
  const inserted = await db.statement(
    `INSERT INTO ward_room_bills(org_id,clinic_id,admission_id,journal_id,amount_paise,actor_id,billed_at)
     VALUES(:org,?,?,?,?,?,?) ON CONFLICT(org_id,admission_id) DO NOTHING RETURNING journal_id AS journalId`,
    p.clinicId, admission, journalId, amountPaise, p.userId, new Date().toISOString(),
  ).first().catch((error: unknown) => {
    if (error instanceof Error && /PERIOD_LOCKED/.test(error.message))
      throw new HTTPException(409, { message: "The accounting period is locked" });
    if (error instanceof Error && /WARD_BILL_UNAVAILABLE/.test(error.message))
      throw new HTTPException(404, { message: "Discharged ward admission unavailable" });
    throw error;
  });
  if (inserted) return c.json({ journalId, amountPaise }, 201);
  const prior = await db.statement(
    "SELECT journal_id AS journalId,amount_paise AS amountPaise FROM ward_room_bills WHERE org_id=:org AND clinic_id=? AND admission_id=?",
    p.clinicId, admission,
  ).first<{ journalId: string; amountPaise: number }>();
  if (!prior) throw new HTTPException(404, { message: "Discharged ward admission unavailable" });
  if (prior.amountPaise !== amountPaise)
    throw new HTTPException(409, { message: "Room charges were already posted" });
  return c.json(prior);
});
