import { kioskPurposeDenied } from "../kiosk-consent";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { courseExpiryCutoff, dispensingPlan } from "../../../../packages/engine/dispensing";
import {
  assessSubstitutionEligibility,
  inferReleaseProfile,
  normalizeComposition,
} from "../../../../packages/engine/medicine-equivalence";
import {
  roundDivide,
  prescriptionApprovalSchema,
  prescriptionQuoteSchema,
  savedPrescriptionDraftSchema,
  signPrescriptionSchema,
  skuSchema,
  type Inventory,
  type Prescription,
} from "../../../../packages/shared/operations";
import type { IntegrationContext } from "../../context";
import { tenantDb } from "../../database";
import { equalHash, tokenHash } from "../../security";
import { staffCredential } from "../../staff-cookie";
import { staffAccess, staffBody } from "../../staff-access";
import { assertStepUpIfRequired, validateStaffSession } from "../../staff-session";
import { clinicalDay, profileAllergies, recordedAllergies, reviewPrescription } from "./prescription-review";
import { stockWriteoffs } from "./stock-writeoffs";
import { completedClinicalReceipt } from "./receipt";
import { releaseStaleRefills } from "../continuity/refills";

type Repo = ReturnType<typeof tenantDb>;
type Batch = Inventory["batches"][number] & { gstBps: number; nti: boolean };
type RxHeader = Omit<
  Prescription,
  "lines" | "allergies" | "reservationId" | "reservationExpiresAt" | "saleId"
> & { allergiesJson: string; profileAllergiesJson: string | null; reviewedAllergiesJson: string | null };
const today = clinicalDay;
const posRoles = staffAccess("CASHIER", "CLINIC_ADMIN");
const checkoutRetryLimit = 2;
const checkoutRetryWindowMs = 150;

function isCheckoutStockConflict(error: unknown): boolean {
  // Local SQLite emits the trigger message directly. D1 adds its constraint envelope.
  return error instanceof Error &&
    (error.message === "STOCK_CONFLICT" ||
      /^D1_ERROR: STOCK_CONFLICT: SQLITE_CONSTRAINT(?: \(extended: SQLITE_CONSTRAINT_TRIGGER\))?$/.test(error.message));
}
const cashierCheckout = z.strictObject({
  prescriptionId: z.uuid(),
  expectedTotalPaise: z.number().int().positive().safe(),
  cashReceived: z.literal(true),
  taxMode: z.enum(["intra", "inter"]),
});

export const clinicalPharmacyRouter = new Hono<IntegrationContext>();
clinicalPharmacyRouter.route("/inventory", stockWriteoffs);

const batchFields = `b.id,b.sku_id AS skuId,s.brand,s.salt,s.strength_mg AS strengthMg,
    s.form,s.gst_bps AS gstBps,s.nti,b.clinic_id AS clinicId,b.batch_no AS batchNo,b.expiry,b.qty_units AS quantity,
    b.reserved_units AS reserved,b.qty_units-b.reserved_units AS available,b.price_paise AS pricePaise,b.cost_paise AS costPaise`;
type BatchRow = Omit<Batch, "nti"> & { nti: number };

type StockRequirement = { skuId: string; strengthMg: number; form: string; cutoff: string };

async function eligibleBatches(db: Repo, clinicId: string, requirements: StockRequirement[]) {
  await releaseStaleRefills(db, clinicId);
  // The extra row preserves the engine's manual-review threshold. The total
  // covers all qualifying lots even when the planner requires manual review.
  const { results } = await db.statement(
    `WITH ranked AS (
       SELECT ${batchFields},ROW_NUMBER() OVER(PARTITION BY b.sku_id ORDER BY b.expiry,b.price_paise,b.id) AS position,
         SUM(b.qty_units-b.reserved_units) OVER(PARTITION BY b.sku_id) AS eligibleUnits
       FROM json_each(?) line
       CROSS JOIN sku s ON s.org_id=:org AND s.id=json_extract(line.value,'$.skuId')
         AND s.strength_mg=json_extract(line.value,'$.strengthMg') AND s.form=json_extract(line.value,'$.form')
       CROSS JOIN inventory_batches b ON b.org_id=s.org_id AND b.sku_id=s.id AND b.clinic_id=?
         AND b.expiry>=json_extract(line.value,'$.cutoff') AND b.qty_units>b.reserved_units
     )
     SELECT * FROM ranked WHERE position<=201`,
    JSON.stringify(requirements), clinicId,
  ).all<BatchRow & { position: number; eligibleUnits: number }>();
  return results.map(({ position: _position, ...batch }) => ({ ...batch, nti: Boolean(batch.nti) }));
}

function signedBatches(db: Repo, rx: Prescription, day: string) {
  // Signing rejects duplicate final SKUs.
  return eligibleBatches(db, rx.clinicId, rx.lines.filter((line) => line.courseEnd >= day)
    .map(({ skuId, strengthMg, form, courseEnd }) => ({ skuId, strengthMg, form, cutoff: courseExpiryCutoff(courseEnd) })));
}

async function batches(db: Repo, clinicId: string, skuIds?: string[]) {
  await releaseStaleRefills(db, clinicId);
  const { results } = await db
    .statement(
      `SELECT ${batchFields}
    FROM inventory_batches b JOIN sku s ON s.org_id=b.org_id AND s.id=b.sku_id
    WHERE b.org_id=:org AND b.clinic_id=?
    ${skuIds ? "AND b.sku_id IN (SELECT value FROM json_each(?))" : ""}
    ORDER BY b.expiry,b.id${skuIds ? "" : " LIMIT 5000"}`,
      clinicId,
      ...(skuIds ? [JSON.stringify(skuIds)] : []),
    )
    .all<BatchRow>();
  return results.map((batch) => ({ ...batch, nti: Boolean(batch.nti) }));
}

const inventoryCursorSchema = z.strictObject({
  e: z.iso.date(),
  i: z.string().min(1).max(120),
});

function parseInventoryCursor(after: string | undefined): { e: string; i: string } | null {
  if (!after) return null;
  try {
    const raw = Buffer.from(after, "base64url").toString("utf8");
    const parsed = inventoryCursorSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // Reject malformed cursor below.
  }
  throw new HTTPException(400, { message: "Invalid inventory cursor" });
}

function encodeInventoryCursor(batch: { expiry: string; id: string }): string {
  return Buffer.from(JSON.stringify({ e: batch.expiry, i: batch.id }), "utf8").toString("base64url");
}

const inventoryQuerySchema = z.object({
  after: z.string().min(1).max(250).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(200),
  q: z.string().trim().max(100).optional(),
  expiryOnly: z.enum(["true", "1", "false", "0"]).optional(),
  batchId: z.string().min(1).max(120).optional(),
});

async function inventoryOverview(
  db: Repo,
  clinicId: string,
  query: z.infer<typeof inventoryQuerySchema>,
) {
  await releaseStaleRefills(db, clinicId);
  const cursor = parseInventoryCursor(query.after);
  const day = today();
  const cutoffDate = new Date(`${day}T00:00:00.000Z`);
  cutoffDate.setUTCDate(cutoffDate.getUTCDate() + 90);
  const cutoff = cutoffDate.toISOString().slice(0, 10);
  const needle = (query.q ?? "").trim().toLowerCase();
  const expOnly = query.expiryOnly === "true" || query.expiryOnly === "1" ? 1 : 0;
  const batchId = query.batchId ?? null;

  const summaryMatchExpr = needle
    ? `(q.batch_id IS NULL OR b.id = q.batch_id)
       AND (q.exp_only = 0 OR b.expiry <= q.cutoff)
       AND (instr(lower(s.brand), q.needle) > 0 OR instr(lower(b.batch_no), q.needle) > 0 OR instr(lower(s.salt), q.needle) > 0)`
    : `(q.batch_id IS NULL OR b.id = q.batch_id)
       AND (q.exp_only = 0 OR b.expiry <= q.cutoff)`;
  const summaryJoin = needle
    ? `JOIN inventory_batches b ON b.org_id = q.org_id AND b.clinic_id = q.clinic_id
       JOIN sku s ON s.org_id = b.org_id AND s.id = b.sku_id`
    : `JOIN inventory_batches b ON b.org_id = q.org_id AND b.clinic_id = q.clinic_id`;

  const [summaryRow, pageResult] = await Promise.all([
    db
      .statement(
        `WITH scope AS (SELECT :org AS org_id, ? AS clinic_id, ? AS day, ? AS cutoff, ? AS needle, ? AS exp_only, ? AS batch_id)
         SELECT
           COUNT(*) AS totalItems,
           COALESCE(SUM(CASE WHEN (b.qty_units - b.reserved_units) > 0 AND b.expiry >= q.day THEN 1 ELSE 0 END), 0) AS inStockCount,
           COALESCE(SUM(CASE WHEN (b.qty_units - b.reserved_units) > 0 AND (b.qty_units - b.reserved_units) <= 10 AND b.expiry >= q.day THEN 1 ELSE 0 END), 0) AS lowStockCount,
           COALESCE(SUM(CASE WHEN b.expiry >= q.day AND b.expiry <= q.cutoff THEN 1 ELSE 0 END), 0) AS expiringCount,
           COALESCE(SUM(CASE WHEN b.expiry < q.day THEN 1 ELSE 0 END), 0) AS expiredCount,
           COALESCE(SUM(CASE WHEN ${summaryMatchExpr} THEN 1 ELSE 0 END), 0) AS matchingItems
         FROM scope q
         ${summaryJoin}`,
        clinicId,
        day,
        cutoff,
        needle,
        expOnly,
        batchId,
      )
      .first<{
        totalItems: number;
        inStockCount: number;
        lowStockCount: number;
        expiringCount: number;
        expiredCount: number;
        matchingItems: number;
      }>(),
    db
      .statement(
        `WITH scope AS (SELECT :org AS org_id, ? AS clinic_id, ? AS cutoff, ? AS needle, ? AS exp_only, ? AS batch_id, ? AS after_exp, ? AS after_id)
         SELECT ${batchFields}
         FROM inventory_batches b
         JOIN sku s ON s.org_id = b.org_id AND s.id = b.sku_id
         CROSS JOIN scope q
         WHERE b.org_id = (SELECT org_id FROM scope) AND b.clinic_id = (SELECT clinic_id FROM scope)
           AND (q.batch_id IS NULL OR b.id = q.batch_id)
           AND (q.exp_only = 0 OR b.expiry <= q.cutoff)
           AND (q.needle = '' OR instr(lower(s.brand), q.needle) > 0 OR instr(lower(b.batch_no), q.needle) > 0 OR instr(lower(s.salt), q.needle) > 0)
           AND (q.after_exp IS NULL OR b.expiry > q.after_exp OR (b.expiry = q.after_exp AND b.id > q.after_id))
         ORDER BY b.expiry, b.id
         LIMIT ?`,
        clinicId,
        cutoff,
        needle,
        expOnly,
        batchId,
        cursor?.e ?? null,
        cursor?.i ?? null,
        query.limit + 1,
      )
      .all<BatchRow>(),
  ]);

  const rows = pageResult.results.slice(0, query.limit).map((batch) => ({
    ...batch,
    nti: Boolean(batch.nti),
  }));
  const hasMore = pageResult.results.length > query.limit;
  const last = rows.at(-1);
  return {
    batches: rows,
    nextCursor: hasMore && last ? encodeInventoryCursor(last) : null,
    summary: summaryRow ?? {
      totalItems: 0,
      inStockCount: 0,
      lowStockCount: 0,
      expiringCount: 0,
      expiredCount: 0,
      matchingItems: 0,
    },
  };
}

const availableRx = `SELECT r.id,r.encounter_id AS encounterId,e.patient_id AS patientId,p.name AS patientName,r.clinic_id AS clinicId,
 r.signed_by AS signedBy,r.signed_at AS signedAt,r.signature_hash AS signatureHash,r.note,
 r.allergies_json AS allergiesJson,p.allergies_json AS profileAllergiesJson,
 (SELECT json_extract(cr.details_json,'$.allergies') FROM clinical_reviews cr
  WHERE cr.org_id=e.org_id AND cr.encounter_id=e.id ORDER BY cr.revision DESC LIMIT 1) AS reviewedAllergiesJson
 FROM signed_prescriptions r JOIN encounters e ON e.org_id=r.org_id AND e.clinic_id=r.clinic_id AND e.id=r.encounter_id
 JOIN patients p ON p.org_id=e.org_id AND p.id=e.patient_id
 JOIN consents c ON c.org_id=e.org_id AND c.encounter_id=e.id AND c.purpose='care' AND c.revoked_at IS NULL
 JOIN encounter_permissions ep ON ep.org_id=r.org_id AND ep.encounter_id=r.encounter_id AND ep.purpose='pharmacy' AND ep.revoked_at IS NULL
 WHERE r.org_id=:org AND r.clinic_id=? AND NOT ${kioskPurposeDenied("e", "pharmacy")}
 AND NOT EXISTS (SELECT 1 FROM reservations v WHERE v.org_id=r.org_id AND v.prescription_id=r.id AND v.status='dispensed')`;

async function prescription(
  db: Repo,
  clinicId: string,
  id: string,
): Promise<Prescription | null> {
  const row = await db
    .statement(`${availableRx} AND r.id=?`, clinicId, id)
    .first<RxHeader>();
  if (!row) return null;
  const { results } = await db
    .statement(
      `SELECT l.id,l.sku_id AS skuId,s.brand,s.salt,s.strength_mg AS strengthMg,
    s.form,l.units,l.course_end AS courseEnd,l.directions,l.allow_equivalent AS allowEquivalent,s.nti,s.schedule_h AS scheduleH
    FROM prescription_lines l JOIN sku s ON s.org_id=l.org_id AND s.id=l.sku_id
    WHERE l.org_id=:org AND l.prescription_id=? ORDER BY l.id`,
      id,
    )
    .all<Prescription["lines"][number]>();
  return {
    ...row,
    allergies: recordedAllergies(
      profileAllergies(row.allergiesJson),
      profileAllergies(row.profileAllergiesJson),
      profileAllergies(row.reviewedAllergiesJson),
    ),
    reservationId: null,
    reservationExpiresAt: null,
    saleId: null,
    lines: results.map((line) => ({
      ...line,
      // Clinical dispensing uses the exact signed SKU. Legacy broad flags
      // do not identify an individually approved alternative.
      allowEquivalent: false,
      nti: Boolean(line.nti),
      scheduleH: Boolean(line.scheduleH),
    })),
  };
}

clinicalPharmacyRouter.get("/catalog", staffAccess("DOCTOR"), async (c) => {
  const p = c.get("principal");
  const now = new Date().toISOString();
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const [{ results }, evidenceRows] = await Promise.all([
    db
      .statement(
        `SELECT s.id,s.brand,s.salt,s.strength_mg AS strengthMg,s.form,s.nti,s.schedule_h AS scheduleH
         FROM sku s WHERE s.org_id=:org ORDER BY s.brand,s.id LIMIT 1000`,
      )
      .all<Record<string, unknown>>(),
    db
      .statement(
        `SELECT id,original_sku_id AS originalSkuId,substitute_sku_id AS substituteSkuId,
           source_reference AS sourceReference,route,release_characteristics AS release,
           excipients_json AS excipientsJson,reviewed_at AS reviewedAt
         FROM verified_medicine_substitutions
         WHERE org_id=:org AND revoked_at IS NULL AND reviewed_at<=?
         ORDER BY reviewed_at DESC,id`,
        now,
      )
      .all<{
        id: string;
        originalSkuId: string;
        substituteSkuId: string;
        sourceReference: string;
        route: string;
        release: string;
        excipientsJson: string;
        reviewedAt: string;
      }>(),
  ]);
  const byOriginal = new Map<string, Array<{
    id: string;
    substituteSkuId: string;
    sourceReference: string;
    route: string;
    release: string;
    excipients: string[];
    reviewedAt: string;
  }>>();
  for (const row of evidenceRows.results) {
    const list = byOriginal.get(row.originalSkuId) ?? [];
    list.push({
      id: row.id,
      substituteSkuId: row.substituteSkuId,
      sourceReference: row.sourceReference,
      route: row.route,
      release: row.release,
      excipients: z.array(z.string()).parse(JSON.parse(row.excipientsJson)),
      reviewedAt: row.reviewedAt,
    });
    byOriginal.set(row.originalSkuId, list);
  }
  return c.json({
    items: results.map((item) => {
      const subs = byOriginal.get(String(item.id)) ?? [];
      return {
        ...item,
        verifiedSubstituteIds: subs.map((s) => s.substituteSkuId),
        verifiedSubstitutions: subs,
      };
    }),
  });
});

clinicalPharmacyRouter.get(
  "/catalog/substitution-evidence",
  staffAccess("DOCTOR", "HOSPITAL_ADMIN", "CLINIC_ADMIN"),
  async (c) => {
    const p = c.get("principal");
    const { results } = await tenantDb({ db: c.env.DB, orgId: p.orgId })
      .statement(
        `SELECT v.id,v.original_sku_id AS originalSkuId,v.substitute_sku_id AS substituteSkuId,
           a.brand AS originalBrand,b.brand AS substituteBrand,
           v.source_reference AS sourceReference,v.route,v.release_characteristics AS release,
           v.excipients_json AS excipientsJson,v.reviewed_by AS reviewedBy,
           v.reviewed_at AS reviewedAt,v.revoked_at AS revokedAt
         FROM verified_medicine_substitutions v
         JOIN sku a ON a.org_id=v.org_id AND a.id=v.original_sku_id
         JOIN sku b ON b.org_id=v.org_id AND b.id=v.substitute_sku_id
         WHERE v.org_id=:org
         ORDER BY v.revoked_at IS NOT NULL,v.reviewed_at DESC,v.id LIMIT 500`,
      )
      .all<{
        id: string;
        originalSkuId: string;
        substituteSkuId: string;
        originalBrand: string;
        substituteBrand: string;
        sourceReference: string;
        route: string;
        release: string;
        excipientsJson: string;
        reviewedBy: string;
        reviewedAt: string;
        revokedAt: string | null;
      }>();
    return c.json({
      items: results.map(({ excipientsJson, ...row }) => ({
        ...row,
        excipients: z.array(z.string()).parse(JSON.parse(excipientsJson)),
      })),
    });
  },
);

clinicalPharmacyRouter.get(
  "/generic-candidates",
  staffAccess("DOCTOR", "CASHIER", "CLINIC_ADMIN", "HOSPITAL_ADMIN"),
  async (c) => {
    const p = c.get("principal");
    const parsed = z
      .object({
        skuId: z.string().min(1).max(100),
        units: z.coerce.number().int().min(1).max(1000).default(1),
        courseEnd: z.iso.date().default(today()),
        encounterId: z.uuid().optional(),
      })
      .safeParse(c.req.query());
    if (!parsed.success) {
      throw new HTTPException(400, { message: "Invalid candidate lookup parameters" });
    }
    const { skuId, units, courseEnd, encounterId } = parsed.data;
    const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
    const [{ results: allSkus }, { results: evidenceRows }, encounterRow] = await Promise.all([
      db
        .statement(
          `SELECT id,brand,salt,strength_mg AS strengthMg,form,nti,schedule_h AS scheduleH,gst_bps AS gstBps
           FROM sku WHERE org_id=:org ORDER BY brand,id LIMIT 1000`,
        )
        .all<Omit<z.infer<typeof skuSchema>, "nti" | "scheduleH"> & { nti: number; scheduleH: number }>(),
      db
        .statement(
          `SELECT id,original_sku_id AS originalSkuId,substitute_sku_id AS substituteSkuId,
             source_reference AS sourceReference,route,release_characteristics AS release,
             excipients_json AS excipientsJson,reviewed_at AS reviewedAt,revoked_at AS revokedAt
           FROM verified_medicine_substitutions WHERE org_id=:org AND original_sku_id=?`,
          skuId,
        )
        .all<{
          id: string;
          originalSkuId: string;
          substituteSkuId: string;
          sourceReference: string;
          route: string;
          release: string;
          excipientsJson: string;
          reviewedAt: string;
          revokedAt: string | null;
        }>(),
      encounterId
        ? db
            .statement(
              `SELECT p.allergies_json AS profileAllergiesJson,
                 (SELECT json_extract(cr.details_json,'$.allergies') FROM clinical_reviews cr
                  WHERE cr.org_id=e.org_id AND cr.encounter_id=e.id ORDER BY cr.revision DESC LIMIT 1) AS reviewedAllergiesJson
               FROM encounters e
               JOIN patients p ON p.org_id=e.org_id AND p.id=e.patient_id
               JOIN consents co ON co.org_id=e.org_id AND co.encounter_id=e.id AND co.purpose='care' AND co.revoked_at IS NULL
               WHERE e.org_id=:org AND e.clinic_id=? AND e.id=?`,
              p.clinicId,
              encounterId,
            )
            .first<{ profileAllergiesJson: string | null; reviewedAllergiesJson: string | null }>()
        : Promise.resolve(null),
    ]);
    const catalog = allSkus.map((item) => ({
      ...item,
      nti: Boolean(item.nti),
      scheduleH: Boolean(item.scheduleH),
    }));
    const originalSku = catalog.find((item) => item.id === skuId);
    if (!originalSku) throw new HTTPException(404, { message: "Medicine not found in catalog" });

    const allergies = encounterRow
      ? recordedAllergies(
          profileAllergies(encounterRow.profileAllergiesJson),
          profileAllergies(encounterRow.reviewedAllergiesJson),
        )
      : [];
    const cutoff = courseExpiryCutoff(courseEnd);
    const normSalt = normalizeComposition(originalSku.salt);
    const candidateSkus = catalog.filter((candidate) =>
      candidate.id !== originalSku.id && normalizeComposition(candidate.salt) === normSalt,
    );
    const requirements = [originalSku, ...candidateSkus].map(({ id, strengthMg, form }) => ({
      skuId: id, strengthMg, form, cutoff,
    }));
    const clinicBatches = await eligibleBatches(db, p.clinicId, requirements);
    const { results: stocked } = await db.statement(
      `SELECT ids.value AS skuId FROM json_each(?) ids WHERE EXISTS (
         SELECT 1 FROM inventory_batches b WHERE b.org_id=:org AND b.clinic_id=?
           AND b.sku_id=ids.value AND b.qty_units>b.reserved_units
       )`,
      JSON.stringify(requirements.map((item) => item.skuId)), p.clinicId,
    ).all<{ skuId: string }>();
    const stockedSkus = new Set(stocked.map((item) => item.skuId));

    function evaluateSku(
      candidate: (typeof catalog)[number],
      activeEvidence?: {
        id: string;
        originalSkuId: string;
        substituteSkuId: string;
        route: string;
        release: string;
        excipients: string[];
        sourceReference: string;
        reviewedAt: string;
      },
      revokedExists = false,
      baselinePaise: number | null = null,
    ) {
      const stockBatches = clinicBatches.filter((batch) => batch.skuId === candidate.id);
      const eligibleUnits = stockBatches[0]?.eligibleUnits ?? 0;
      const earliestExpiry = stockBatches.map((batch) => batch.expiry).sort()[0] ?? null;
      const hasAnyStock = stockedSkus.has(candidate.id);

      const equiv = assessSubstitutionEligibility({
        original: originalSku!,
        candidate,
        allergies,
        activeEvidence,
        revokedEvidenceExists: revokedExists,
      });

      const plan = dispensingPlan(
        {
          id: encounterId ?? "00000000-0000-4000-8000-000000000000",
          encounterId: encounterId ?? "00000000-0000-4000-8000-000000000000",
          patientId: "00000000-0000-4000-8000-000000000000",
          patientName: "Candidate Check",
          clinicId: p.clinicId,
          signedBy: p.userId,
          signedAt: new Date().toISOString(),
          signatureHash: "",
          note: "Check",
          allergies,
          reservationId: null,
          reservationExpiresAt: null,
          saleId: null,
          lines: [
            {
              ...candidate,
              id: "00000000-0000-4000-8000-000000000000",
              skuId: candidate.id,
              units,
              courseEnd,
              directions: "Check",
              allowEquivalent: false,
            },
          ],
        },
        { batches: stockBatches },
        today(),
      );
      const totalCoursePaise = plan.complete ? plan.totalPaise : null;

      let rejectionCode = equiv.reasonCode;
      let rejectionReason: string | null = null;
      if (rejectionCode === "UNVERIFIED_PAIR") {
        rejectionReason = "Identical salt alone is insufficient; reviewed catalogue evidence is required.";
      } else if (rejectionCode === "EVIDENCE_REVOKED") {
        rejectionReason = "Previous catalogue verification for this pair was revoked.";
      } else if (rejectionCode === "RELEASE_MISMATCH") {
        rejectionReason = "Release profile differs from prescribed SKU.";
      } else if (rejectionCode === "WRONG_STRENGTH") {
        rejectionReason = "Strength differs from prescribed SKU.";
      } else if (rejectionCode === "WRONG_FORM") {
        rejectionReason = "Dosage form differs from prescribed SKU.";
      } else if (rejectionCode === "NTI_RESTRICTED") {
        rejectionReason = "Narrow Therapeutic Index medicine is ineligible for substitution.";
      } else if (rejectionCode === "EXCIPIENT_ALLERGY") {
        rejectionReason = "Recorded allergy matches a verified excipient.";
      } else if (rejectionCode === "ALLERGY_CONFLICT") {
        rejectionReason = "Recorded patient allergy conflicts with this medicine.";
      } else if (!plan.complete) {
        rejectionCode = eligibleUnits === 0 && hasAnyStock ? "EXPIRY_BEFORE_COURSE_BUFFER" : "INSUFFICIENT_STOCK";
        rejectionReason = plan.issues[0]?.reason ?? "Insufficient valid stock through course end + 14 days.";
      }

      const eligible = equiv.eligible && plan.complete && !rejectionCode;
      const savingsPaise =
        eligible && baselinePaise !== null && totalCoursePaise !== null
          ? baselinePaise - totalCoursePaise
          : null;

      return {
        sku: candidate,
        verified: candidate.id === originalSku!.id || Boolean(activeEvidence),
        eligible,
        evidenceId: activeEvidence?.id ?? null,
        route: activeEvidence?.route ?? null,
        release: activeEvidence?.release ?? inferReleaseProfile(candidate.brand),
        excipients: activeEvidence?.excipients ?? [],
        eligibleUnits,
        earliestExpiry,
        totalCoursePaise,
        savingsPaise,
        rejectionCode,
        rejectionReason,
      };
    }

    const originalEval = evaluateSku(originalSku);
    const activeBySub = new Map<string, {
      id: string;
      originalSkuId: string;
      substituteSkuId: string;
      route: string;
      release: string;
      excipients: string[];
      sourceReference: string;
      reviewedAt: string;
    }>();
    const revokedSubs = new Set<string>();
    const now = new Date().toISOString();
    for (const row of evidenceRows) {
      if (row.revokedAt === null && row.reviewedAt <= now) {
        activeBySub.set(row.substituteSkuId, {
          id: row.id,
          originalSkuId: row.originalSkuId,
          substituteSkuId: row.substituteSkuId,
          route: row.route,
          release: row.release,
          excipients: z.array(z.string()).parse(JSON.parse(row.excipientsJson)),
          sourceReference: row.sourceReference,
          reviewedAt: row.reviewedAt,
        });
      } else if (row.revokedAt !== null) {
        revokedSubs.add(row.substituteSkuId);
      }
    }

    const candidates = candidateSkus.map((candidate) =>
        evaluateSku(
          candidate,
          activeBySub.get(candidate.id),
          revokedSubs.has(candidate.id),
          originalEval.totalCoursePaise,
        ),
      );

    return c.json({
      original: originalEval,
      candidates,
      catalogueLimitations:
        "Catalogue evidence covers verified local pairs only; unverified same-salt SKUs are excluded pending clinician/pharmacist catalogue verification.",
    });
  },
);

const syntheticEvidence = z.strictObject({
  originalSkuId: z.string().min(1).max(100),
  substituteSkuId: z.string().min(1).max(100),
  sourceReference: z.string().trim().max(400).regex(/^SYNTHETIC: .+/),
  route: z.string().trim().min(1).max(80),
  release: z.string().trim().min(1).max(120),
  excipients: z.array(z.string().trim().min(1).max(100)).max(80),
  independentlyVerified: z.literal(true),
});

function syntheticCatalogueAllowed(request: Request, environment: string) {
  return environment === "test" && ["127.0.0.1", "localhost"].includes(new URL(request.url).hostname);
}

clinicalPharmacyRouter.post("/catalog/substitution-evidence", staffAccess("DOCTOR"), async (c) => {
  if (!syntheticCatalogueAllowed(c.req.raw, c.env.ENVIRONMENT))
    throw new HTTPException(503, { message: "Synthetic catalogue workflow is unavailable" });
  const input = await staffBody(c.req.raw, syntheticEvidence);
  const principal = c.get("principal");
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  const [{ results: pairRows }] = await Promise.all([
    db
      .statement(
        "SELECT id,brand,salt,strength_mg AS strengthMg,form,nti,schedule_h AS scheduleH FROM sku WHERE org_id=:org AND id IN (?,?)",
        input.originalSkuId,
        input.substituteSkuId,
      )
      .all<{
        id: string;
        brand: string;
        salt: string;
        strengthMg: number;
        form: "tablet" | "capsule";
        nti: number;
        scheduleH: number;
      }>(),
  ]);
  const origSku = pairRows.find((r) => r.id === input.originalSkuId);
  const subSku = pairRows.find((r) => r.id === input.substituteSkuId);
  if (origSku && subSku) {
    const check = assessSubstitutionEligibility({
      original: { ...origSku, nti: Boolean(origSku.nti), scheduleH: Boolean(origSku.scheduleH) },
      candidate: { ...subSku, nti: Boolean(subSku.nti), scheduleH: Boolean(subSku.scheduleH) },
      allergies: [],
      activeEvidence: {
        id: "candidate-check",
        originalSkuId: origSku.id,
        substituteSkuId: subSku.id,
        route: input.route,
        release: input.release,
        excipients: input.excipients,
        sourceReference: input.sourceReference,
        reviewedAt: new Date().toISOString(),
      },
    });
    if (!check.eligible) {
      throw new HTTPException(409, { message: "Catalogue pair is ineligible or mismatched" });
    }
  }
  const id = crypto.randomUUID();
  const result = await db.statement(
    `INSERT INTO verified_medicine_substitutions
     (org_id,id,original_sku_id,substitute_sku_id,source_reference,reviewed_by,reviewed_at,
      route,release_characteristics,excipients_json)
     SELECT a.org_id,?,a.id,b.id,?,?,?,?,?,?
     FROM sku a JOIN sku b ON b.org_id=a.org_id AND b.id=? AND b.id<>a.id
     WHERE a.org_id=:org AND a.id=? AND a.nti=0 AND b.nti=0
       AND lower(a.salt)=lower(b.salt) AND a.strength_mg=b.strength_mg
       AND a.form=b.form AND a.schedule_h=b.schedule_h
     ON CONFLICT DO NOTHING`,
    id, input.sourceReference, principal.userId, new Date().toISOString(), input.route, input.release,
    JSON.stringify(input.excipients), input.substituteSkuId, input.originalSkuId,
  ).run();
  if (result.meta.changes !== 1) throw new HTTPException(409, { message: "Catalogue pair is ineligible or already verified" });
  return c.json({ id }, 201);
});

clinicalPharmacyRouter.post("/catalog/substitution-evidence/:id/revoke", staffAccess("DOCTOR"), async (c) => {
  if (!syntheticCatalogueAllowed(c.req.raw, c.env.ENVIRONMENT))
    throw new HTTPException(503, { message: "Synthetic catalogue workflow is unavailable" });
  const id = z.uuid().safeParse(c.req.param("id"));
  const principal = c.get("principal");
  if (!id.success) throw new HTTPException(404, { message: "Catalogue evidence unavailable" });
  const result = await tenantDb({ db: c.env.DB, orgId: principal.orgId }).statement(
    `UPDATE verified_medicine_substitutions SET revoked_at=?
     WHERE org_id=:org AND id=? AND reviewed_by=? AND revoked_at IS NULL`,
    new Date().toISOString(), id.data, principal.userId,
  ).run();
  if (result.meta.changes !== 1) throw new HTTPException(404, { message: "Catalogue evidence unavailable" });
  return c.json({ revoked: true });
});

const newSku = skuSchema.strict().extend({
  brand: z.string().trim().min(1).max(120),
  salt: z.string().trim().min(1).max(120),
  strengthMg: z.number().int().positive().max(100000),
});

clinicalPharmacyRouter.post(
  "/catalog",
  staffAccess("HOSPITAL_ADMIN"),
  async (c) => {
    const p = c.get("principal");
    const item = await staffBody(c.req.raw, newSku);
    const stored = await tenantDb({ db: c.env.DB, orgId: p.orgId })
      .statement(
        `INSERT INTO sku(org_id,id,brand,salt,strength_mg,form,nti,schedule_h,gst_bps)
     VALUES(:org,?,?,?,?,?,?,?,?) ON CONFLICT(org_id,id) DO NOTHING RETURNING id`,
        item.id,
        item.brand,
        item.salt,
        item.strengthMg,
        item.form,
        Number(item.nti),
        Number(item.scheduleH),
        item.gstBps,
      )
      .first<{ id: string }>();
    if (!stored)
      throw new HTTPException(409, {
        message: "Medicine catalog identifier already exists",
      });
    return c.json(stored, 201);
  },
);

const editableEncounter = `FROM encounters e JOIN consents c ON c.org_id=e.org_id
  AND c.encounter_id=e.id AND c.purpose='care' AND c.revoked_at IS NULL
  WHERE e.org_id=:org AND e.clinic_id=? AND e.id=? AND e.status<>'emergency'
  AND NOT EXISTS (SELECT 1 FROM signed_prescriptions r WHERE r.org_id=e.org_id AND r.encounter_id=e.id)`;

clinicalPharmacyRouter.get("/prescriptions/draft/:id", staffAccess("DOCTOR"), async (c) => {
  const p = c.get("principal");
  const id = z.uuid().parse(c.req.param("id"));
  const row = await tenantDb({ db: c.env.DB, orgId: p.orgId }).statement(
    `SELECT (SELECT draft_json FROM clinician_prescription_drafts d
     WHERE d.org_id=e.org_id AND d.encounter_id=e.id AND d.actor_id=?) AS draft
     ${editableEncounter}`,
    p.userId, p.clinicId, id,
  ).first<{ draft: string | null }>();
  if (!row) throw new HTTPException(404, { message: "Draft encounter unavailable" });
  return c.json(row.draft ? savedPrescriptionDraftSchema.parse(JSON.parse(row.draft)) : null);
});

clinicalPharmacyRouter.put("/prescriptions/draft/:id", staffAccess("DOCTOR"), async (c) => {
  const p = c.get("principal");
  const id = z.uuid().parse(c.req.param("id"));
  const draft = await staffBody(c.req.raw, savedPrescriptionDraftSchema);
  const saved = { ...draft, revision: draft.revision + 1 };
  const row = await tenantDb({ db: c.env.DB, orgId: p.orgId }).statement(
    `INSERT INTO clinician_prescription_drafts(org_id,encounter_id,actor_id,revision,draft_json)
     SELECT e.org_id,e.id,?,?,? ${editableEncounter}
       AND (?=0 OR EXISTS (SELECT 1 FROM clinician_prescription_drafts d WHERE d.org_id=e.org_id AND d.encounter_id=e.id AND d.actor_id=?))
     ON CONFLICT(org_id,encounter_id,actor_id) DO UPDATE SET revision=excluded.revision,draft_json=excluded.draft_json
     WHERE clinician_prescription_drafts.revision=?
     RETURNING revision`,
    p.userId, saved.revision, JSON.stringify(saved), p.clinicId, id, draft.revision, p.userId, draft.revision,
  ).first();
  if (!row) throw new HTTPException(409, { message: "Draft encounter or revision changed" });
  return c.json(saved);
});

clinicalPharmacyRouter.post(
  "/prescriptions/quote",
  staffAccess("DOCTOR"),
  async (c) => {
    const p = c.get("principal");
    const draft = await staffBody(c.req.raw, signPrescriptionSchema);
    const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
    const checkedAt = new Date().toISOString();
    const { snapshot, approval } = await reviewPrescription(
      db, p, draft, checkedAt, (ids) => batches(db, p.clinicId, ids),
    );
    return c.json(prescriptionQuoteSchema.parse({
      checkedAt, approval, allergies: snapshot.allergies, lines: snapshot.lines, warnings: snapshot.warnings,
    }));
  },
);

clinicalPharmacyRouter.post(
  "/prescriptions",
  staffAccess("DOCTOR"),
  async (c) => {
    const p = c.get("principal");
    const { draft, checkedAt, approval } = await staffBody(c.req.raw, prescriptionApprovalSchema);
    const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
    const age = Date.now() - Date.parse(checkedAt);
    if (age < 0 || age > 5 * 60_000 || today(new Date(checkedAt)) !== today())
      throw new HTTPException(409, { message: "Stock review expired. Check availability again." });
    const review = await reviewPrescription(
      db, p, draft, checkedAt, (ids) => batches(db, p.clinicId, ids),
    );
    if (!review.approval || !equalHash(approval, review.approval))
      throw new HTTPException(409, { message: "The prescription or eligibility changed. Review a fresh quote." });
    const { snapshot } = review;
    const id = crypto.randomUUID();
    const at = new Date().toISOString();
    const signatureHash = await tokenHash(
      JSON.stringify({ org: p.orgId, signer: p.userId, at, snapshot }),
    );
    try {
      await db.batch([
        db.statement(
          `INSERT INTO encounter_permissions(org_id,encounter_id,purpose,granted_at,actor_id)
         VALUES(:org,?,'pharmacy',?,?) ON CONFLICT(org_id,encounter_id,purpose) DO NOTHING`,
          draft.encounterId,
          at,
          p.userId,
        ),
        db.statement(
          `INSERT INTO signed_prescriptions(org_id,id,encounter_id,clinic_id,signed_by,signed_at,signature_hash,note,allergies_json,clinical_snapshot_json)
         VALUES(:org,?,?,?,?,?,?,?,?,?)`,
          id,
          draft.encounterId,
          p.clinicId,
          p.userId,
          at,
          signatureHash,
          draft.note,
          JSON.stringify(snapshot.allergies),
          JSON.stringify(snapshot),
        ),
        ...draft.lines.map((line, index) =>
          db.statement(
            `INSERT INTO prescription_lines(org_id,id,prescription_id,sku_id,units,course_end,directions,allow_equivalent)
         VALUES(:org,?,?,?,?,?,?,0)`,
            crypto.randomUUID(),
            id,
            snapshot.lines[index]!.finalSku.id,
            line.units,
            line.courseEnd,
            line.directions,
          ),
        ),
      ]);
    } catch {
      throw new HTTPException(409, {
        message:
          "Prescription could not be signed. Check clinic consent, catalog and existing prescriptions.",
      });
    }
    return c.json({ id }, 201);
  },
);

clinicalPharmacyRouter.get("/inflow", posRoles, async (c) => {
  const p = c.get("principal");
  const { results } = await tenantDb({ db: c.env.DB, orgId: p.orgId })
    .statement(`${availableRx} ORDER BY r.signed_at DESC LIMIT 50`, p.clinicId)
    .all<RxHeader>();
  return c.json({
    prescriptions: results.map(({ id, patientName, signedAt }) => ({
      id,
      patientName,
      signedAt,
    })),
  });
});

clinicalPharmacyRouter.get("/prescriptions/encounter/:id", staffAccess("DOCTOR"), async (c) => {
  const p = c.get("principal");
  const { id } = z.object({ id: z.uuid() }).parse(c.req.param());
  const record = await tenantDb({ db: c.env.DB, orgId: p.orgId }).statement(
    `SELECT rx.id, rx.clinical_snapshot_json AS snapshot
     FROM signed_prescriptions rx
     JOIN consents c ON c.org_id=rx.org_id AND c.encounter_id=rx.encounter_id AND c.purpose='care' AND c.revoked_at IS NULL
     WHERE rx.org_id=:org AND rx.clinic_id=? AND rx.encounter_id=?`,
    p.clinicId, id,
  ).first<{ id: string; snapshot: string | null }>();
  if (!record) throw new HTTPException(404, { message: "Signed prescription unavailable" });
  if (!record.snapshot) {
    const { results } = await tenantDb({ db: c.env.DB, orgId: p.orgId }).statement(
      `SELECT s.brand,s.salt,s.strength_mg AS strengthMg,s.form,l.units,l.course_end AS courseEnd,l.directions
       FROM prescription_lines l JOIN sku s ON s.org_id=l.org_id AND s.id=l.sku_id
       WHERE l.org_id=:org AND l.prescription_id=? ORDER BY l.id`,
      record.id,
    ).all();
    return c.json({ id: record.id, lines: results, quote: null });
  }
  const snapshot = JSON.parse(record.snapshot);
  const draft = signPrescriptionSchema.parse(snapshot.draft);
  const quote = prescriptionQuoteSchema.parse({ ...snapshot, approval: null });
  return c.json({
    id: record.id, quote,
    lines: draft.lines.map((line, index) => ({
      ...quote.lines[index]!.finalSku,
      units: line.units, courseEnd: line.courseEnd, directions: line.directions,
    })),
  });
});

clinicalPharmacyRouter.get("/inflow/:id/quote", posRoles, async (c) => {
  const p = c.get("principal");
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const rx = await prescription(db, p.clinicId, c.req.param("id"));
  if (!rx)
    throw new HTTPException(404, { message: "Prescription unavailable" });
  const day = today();
  const plan = dispensingPlan(rx, { batches: await signedBatches(db, rx, day) }, day);
  const snapshotRow = await db
    .statement(
      "SELECT clinical_snapshot_json AS snapshot FROM signed_prescriptions WHERE org_id=:org AND clinic_id=? AND id=?",
      p.clinicId,
      rx.id,
    )
    .first<{ snapshot: string | null }>();
  if (!snapshotRow?.snapshot) return c.json(plan);
  try {
    const parsedSnapshot = prescriptionQuoteSchema.safeParse({
      ...JSON.parse(snapshotRow.snapshot),
      approval: null,
    });
    if (!parsedSnapshot.success) return c.json(plan);
    const linesSummary = parsedSnapshot.data.lines.map((line) => ({
      prescribedSku: line.prescribedSku,
      finalSku: line.finalSku,
      ...(line.substitutionEvidenceId ? { substitutionEvidenceId: line.substitutionEvidenceId } : {}),
      units: line.units,
      originalTotalPaise: line.originalTotalPaise,
      quotedTotalPaise: line.quotedTotalPaise,
      savingsPaise:
        line.originalTotalPaise !== null && line.quotedTotalPaise !== null
          ? Math.max(0, line.originalTotalPaise - line.quotedTotalPaise)
          : 0,
      signedAt: rx.signedAt,
    }));
    return c.json({ ...plan, linesSummary });
  } catch {
    return c.json(plan);
  }
});

clinicalPharmacyRouter.get("/receipts/:id", posRoles, async (c) => {
  const p = c.get("principal");
  const input = z.object({ id: z.uuid(), day: z.iso.date().optional() })
    .safeParse({ id: c.req.param("id"), day: c.req.query("day") });
  if (!input.success) throw new HTTPException(400, { message: "Invalid receipt reference or posted date" });
  const receipt = await completedClinicalReceipt(
    tenantDb({ db: c.env.DB, orgId: p.orgId }), p.clinicId, input.data.id, input.data.day ?? null,
  );
  const cash = receipt?.payments.find(({ method }) => method === "cash");
  if (!receipt || !cash) throw new HTTPException(404, { message: "Cash receipt unavailable" });
  return c.json({ ...receipt, method: cash.method, amountPaise: cash.amountPaise });
});

clinicalPharmacyRouter.get(
  "/inventory",
  staffAccess("CASHIER", "CLINIC_ADMIN", "HOSPITAL_ADMIN"),
  async (c) => {
    const parsed = inventoryQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      throw new HTTPException(400, { message: "Invalid inventory filter parameters" });
    }
    const p = c.get("principal");
    const page = await inventoryOverview(
      tenantDb({ db: c.env.DB, orgId: p.orgId }),
      p.clinicId,
      parsed.data,
    );
    return c.json({
      batches:
        p.role === "CASHIER"
          ? page.batches.map(({ costPaise: _cost, ...batch }) => batch)
          : page.batches,
      nextCursor: page.nextCursor,
      summary: page.summary,
    });
  },
);

clinicalPharmacyRouter.post("/checkout", posRoles, async (c) => {
  const p = c.get("principal");
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const payload = await staffBody(c.req.raw, cashierCheckout);
  const key = z.uuid().safeParse(c.req.header("Idempotency-Key"));
  if (!key.success)
    throw new HTTPException(400, { message: "Checkout reference required" });
  const hash = await tokenHash(JSON.stringify(payload));
  const replay = () =>
    db
      .statement(
        `SELECT cr.request_hash,s.id,s.total_paise AS totalPaise,s.created_at AS createdAt
    FROM command_receipts cr JOIN sales s ON s.org_id=cr.org_id AND s.id=cr.result_id AND s.clinic_id=? AND s.status='completed'
    WHERE cr.org_id=:org AND cr.actor_id=? AND cr.kind='checkout' AND cr.key=?`,
        p.clinicId,
        p.userId,
        key.data,
      )
      .first<{
        request_hash: string;
        id: string;
        totalPaise: number;
        createdAt: string;
      }>();
  function reply(
    value: NonNullable<Awaited<ReturnType<typeof replay>>>,
    status: 200 | 201,
  ) {
    if (value.request_hash !== hash)
      throw new HTTPException(409, {
        message: "Checkout reference already used",
      });
    return c.json(
      {
        id: value.id,
        totalPaise: value.totalPaise,
        createdAt: value.createdAt,
      },
      status,
    );
  }
  const prior = await replay();
  if (prior) return reply(prior, 200);
  const retryDeadline = performance.now() + checkoutRetryWindowMs;
  const retryAllowed = () => !c.req.raw.signal.aborted && performance.now() < retryDeadline;
  const conflict = (code: string, message: string) =>
    c.json({ error: { code, message, requestId: c.get("requestId") } }, 409);

  for (let attempt = 0; attempt <= checkoutRetryLimit; attempt += 1) {
    if (attempt > 0) {
      if (!retryAllowed()) break;
      const credential = staffCredential(c);
      const session = credential
        ? await validateStaffSession(c.env, credential.token)
        : null;
      if (!session) throw new HTTPException(401, { message: "Staff session required" });
      const current = session.principal;
      if (current.orgId !== p.orgId || current.clinicId !== p.clinicId ||
          current.userId !== p.userId || current.role !== p.role) {
        throw new HTTPException(403, { message: "Checkout access changed" });
      }
    }
    const rx = await prescription(db, p.clinicId, payload.prescriptionId);
    if (!rx) {
      const winner = await replay();
      if (winner) return reply(winner, 200);
      throw new HTTPException(404, { message: "Prescription unavailable" });
    }
    const day = today();
    const stock = await signedBatches(db, rx, day);
    const plan = dispensingPlan(rx, { batches: stock }, day);
    if (!plan.complete || plan.totalPaise !== payload.expectedTotalPaise) {
      const winner = await replay();
      if (winner) return reply(winner, 200);
      return conflict(
        "CHECKOUT_QUOTE_CHANGED",
        "Prescription eligibility, stock, or price changed. Review a fresh quote.",
      );
    }
    const byBatch = new Map(stock.map((batch) => [batch.id, batch]));
    const tax = plan.allocation.reduce((sum, line) => {
      const rate = byBatch.get(line.batchId)?.gstBps ?? 0;
      return (
        sum +
        roundDivide(
          BigInt(line.units) * BigInt(line.unitPricePaise) * BigInt(rate),
          BigInt(10000 + rate),
        )
      );
    }, 0);
    const cogs = plan.allocation.reduce((sum, line) => sum + line.costPaise, 0);
    const net = plan.totalPaise - tax;
    const cgst = payload.taxMode === "intra" ? roundDivide(BigInt(tax), 2n) : 0;
    const sgst = payload.taxMode === "intra" ? tax - cgst : 0;
    const igst = payload.taxMode === "inter" ? tax : 0;
    const reservation = crypto.randomUUID();
    const id = crypto.randomUUID();
    const journal = crypto.randomUUID();
    const at = new Date();
    const stamp = at.toISOString();
    const amounts: Array<[string, number, number]> = [
      ["cash", plan.totalPaise, 0],
      ["revenue", 0, net],
      ["gst_payable", 0, tax],
      ["cogs", cogs, 0],
      ["inventory", 0, cogs],
    ];
    if (attempt > 0 && !retryAllowed()) break;
    try {
      await db.batch([
        db.statement(
          `INSERT INTO reservations(org_id,id,prescription_id,clinic_id,created_by,created_at,expires_at,status)
          VALUES(:org,?,?,?,?,?,?,'held')`,
          reservation,
          rx.id,
          p.clinicId,
          p.userId,
          stamp,
          new Date(at.getTime() + 60_000).toISOString(),
        ),
        ...plan.allocation.map((line) =>
          db.statement(
            `INSERT INTO reservation_lines(org_id,reservation_id,line_id,batch_id,units,unit_price_paise,unit_cost_paise)
          VALUES(:org,?,?,?,?,?,?)`,
            reservation,
            line.lineId,
            line.batchId,
            line.units,
            line.unitPricePaise,
            byBatch.get(line.batchId)?.costPaise ?? 0,
          ),
        ),
        db.statement(
          `INSERT INTO sales(org_id,id,reservation_id,clinic_id,created_by,created_at,status,total_paise,net_paise,tax_paise,cgst_paise,sgst_paise,igst_paise,cost_paise)
          VALUES(:org,?,?,?,?,?,'pending',?,?,?,?,?,?,?)`,
          id,
          reservation,
          p.clinicId,
          p.userId,
          stamp,
          plan.totalPaise,
          net,
          tax,
          cgst,
          sgst,
          igst,
          cogs,
        ),
        db.statement(
          "INSERT INTO sale_payments(org_id,sale_id,method,amount_paise) VALUES(:org,?,'cash',?)",
          id,
          plan.totalPaise,
        ),
        db.statement(
          "INSERT INTO journals(org_id,id,clinic_id,ref_type,ref_id,date,status) VALUES(:org,?,?,'sale',?,?,'draft')",
          journal,
          p.clinicId,
          id,
          today(at),
        ),
        ...amounts
          .filter(([, debit, credit]) => debit || credit)
          .map(([account, debit, credit]) =>
            db.statement(
              "INSERT INTO journal_lines(org_id,id,journal_id,account,debit_paise,credit_paise) VALUES(:org,?,?,?,?,?)",
              crypto.randomUUID(),
              journal,
              account,
              debit,
              credit,
            ),
          ),
        db.statement(
          "UPDATE journals SET status='posted' WHERE org_id=:org AND clinic_id=? AND id=?",
          p.clinicId,
          journal,
        ),
        db.statement(
          "UPDATE reservations SET status='dispensed' WHERE org_id=:org AND clinic_id=? AND id=?",
          p.clinicId,
          reservation,
        ),
        db.statement(
          "UPDATE sales SET status='completed' WHERE org_id=:org AND clinic_id=? AND id=?",
          p.clinicId,
          id,
        ),
        db.statement(
          "INSERT INTO command_receipts(org_id,actor_id,kind,key,request_hash,result_id) VALUES(:org,?,'checkout',?,?,?)",
          p.userId,
          key.data,
          hash,
          id,
        ),
      ]);
    } catch (error) {
      const winner = await replay();
      if (winner) return reply(winner, 200);
      if (isCheckoutStockConflict(error)) continue;
      throw new HTTPException(409, {
        message: "Checkout could not be posted. Review stock and accounting status.",
      });
    }
    return reply(
      { request_hash: hash, id, totalPaise: plan.totalPaise, createdAt: stamp },
      201,
    );
  }
  const winner = await replay();
  if (winner) return reply(winner, 200);
  return conflict("CHECKOUT_STOCK_CONFLICT", "Stock changed during checkout. Review a fresh quote.");
});

export const postedLedgerRouter = new Hono<IntegrationContext>();
postedLedgerRouter.get(
  "/",
  staffAccess("SUPER_ADMIN", "OWNER", "HOSPITAL_ADMIN"),
  async (c) => {
    const p = c.get("principal");
    const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
    const [accounts, entries, settings, count] = await Promise.all([
      db
        .statement(`SELECT l.account,SUM(l.debit_paise) AS debitPaise,SUM(l.credit_paise) AS creditPaise
      FROM journal_lines l JOIN journals j ON j.org_id=l.org_id AND j.id=l.journal_id AND j.status='posted'
      WHERE l.org_id=:org GROUP BY l.account ORDER BY l.account`)
        .all(),
      db
        .statement(`SELECT j.id,j.ref_id AS referenceId,j.ref_type AS referenceType,j.date,
      SUM(l.debit_paise) AS debitPaise,SUM(l.credit_paise) AS creditPaise
      FROM journals j JOIN journal_lines l ON l.org_id=j.org_id AND l.journal_id=j.id
      WHERE j.org_id=:org AND j.status='posted' GROUP BY j.id,j.ref_id,j.ref_type,j.date ORDER BY j.date DESC,j.id LIMIT 100`)
        .all(),
      db
        .statement(
          "SELECT lock_date AS lockDate FROM accounting_settings WHERE org_id=:org",
        )
        .first<{ lockDate: string | null }>(),
      db.statement(
        "SELECT COUNT(*) AS posted FROM journals WHERE org_id=:org AND status='posted'",
      ).first<{ posted: number }>(),
    ]);
    return c.json({
      accounts: accounts.results,
      entries: entries.results,
      journalCount: count?.posted ?? 0,
      lockDate: settings?.lockDate ?? null,
    });
  },
);

postedLedgerRouter.post("/lock", staffAccess("SUPER_ADMIN"), async (c) => {
  assertStepUpIfRequired(c);
  const p = c.get("principal");
  const { lockDate } = await staffBody(
    c.req.raw,
    z.strictObject({
      lockDate: z.iso.date().refine((date) => date <= today()),
    }),
  );
  const changed = await tenantDb({ db: c.env.DB, orgId: p.orgId })
    .statement(
      `INSERT INTO accounting_settings(org_id,lock_date) VALUES(:org,?)
     ON CONFLICT(org_id) DO UPDATE SET lock_date=excluded.lock_date WHERE accounting_settings.lock_date IS NULL OR accounting_settings.lock_date<excluded.lock_date
     RETURNING lock_date AS lockDate`,
      lockDate,
    )
    .first();
  if (!changed)
    throw new HTTPException(409, { message: "The period is already locked" });
  return c.json(changed);
});
