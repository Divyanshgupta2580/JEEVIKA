import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Principal } from "../../../../packages/shared/integration";
import type { IntegrationContext } from "../../context";
import { tenantDb } from "../../database";
import { staffAccess, staffBody } from "../../staff-access";

const pageSize = 30;
const access = staffAccess("HOSPITAL_ADMIN", "SUPER_ADMIN", "OWNER", "CLINIC_ADMIN", "CASHIER");
const readSchema = z.strictObject({
  sequences: z.array(z.number().int().positive()).min(1).max(pageSize),
});

function clinicScope(principal: Principal) {
  if (principal.role !== "CLINIC_ADMIN" && principal.role !== "CASHIER")
    return { sql: "", values: [] };
  if (!principal.clinicId)
    throw new HTTPException(403, { message: "Clinic assignment required" });
  return { sql: " AND n.clinic_id=?", values: [principal.clinicId] };
}

type EventRow = {
  sequence: number;
  kind: "low_stock" | "pharmacy";
  referenceId: string;
  timestamp: string;
  clinicId: string;
  clinicName: string;
  amountPaise: number | null;
  stockUnits: number | null;
  itemName: string | null;
  batchNumber: string | null;
  read: 0 | 1;
};

export const notificationsRouter = new Hono<IntegrationContext>();

notificationsRouter.get("/", access, async (c) => {
  const principal = c.get("principal");
  const scope = clinicScope(principal);
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  const { results } = await db.statement(
    `WITH recent AS (
      SELECT n.* FROM operational_notifications n WHERE n.org_id=:org${scope.sql}
      ORDER BY n.sequence DESC LIMIT ${pageSize}
    )
    SELECT n.sequence,n.kind,n.reference_id AS referenceId,n.created_at AS timestamp,
      n.clinic_id AS clinicId,c.name AS clinicName,n.amount_paise AS amountPaise,n.stock_units AS stockUnits,
      s.brand AS itemName,b.batch_no AS batchNumber, r.notification_sequence IS NOT NULL AS read
    FROM recent n JOIN clinics c ON c.org_id=n.org_id AND c.id=n.clinic_id
    LEFT JOIN operational_notification_reads r ON r.org_id=n.org_id AND r.user_id=? AND r.notification_sequence=n.sequence
    LEFT JOIN inventory_batches b ON n.kind='low_stock' AND b.org_id=n.org_id AND b.clinic_id=n.clinic_id AND b.id=n.reference_id
    LEFT JOIN sku s ON s.org_id=b.org_id AND s.id=b.sku_id
    ORDER BY n.sequence DESC`,
    ...scope.values, principal.userId,
  ).all<EventRow>();
  return c.json({ events: results.map((row) => ({ ...row, read: Boolean(row.read) })) });
});

notificationsRouter.post("/read", access, async (c) => {
  const principal = c.get("principal");
  const scope = clinicScope(principal);
  const { sequences } = await staffBody(c.req.raw, readSchema);
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  await db.statement(
    `INSERT INTO operational_notification_reads(org_id,user_id,notification_sequence)
    SELECT n.org_id,?,n.sequence FROM operational_notifications n
    WHERE n.org_id=:org${scope.sql} AND n.sequence IN (SELECT value FROM json_each(?))
    ON CONFLICT(org_id,user_id,notification_sequence) DO NOTHING`,
    principal.userId, ...scope.values, JSON.stringify(sequences),
  ).run();
  return c.json({ ok: true });
});
