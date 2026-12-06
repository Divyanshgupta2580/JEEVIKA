import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  courseExpiryCutoff,
  dispensingPlan,
  hasRecordedMedicineAllergy,
} from "../../../../packages/engine/dispensing";
import { assessSubstitutionEligibility } from "../../../../packages/engine/medicine-equivalence";
import { checkHerbDrugInteractions } from "../../../../packages/engine/herbDrugInteractions";
import { ayushNoteSchema } from "../../../../packages/shared/ayush";
import { signedReviewDetailsSchema, type Principal } from "../../../../packages/shared/integration";
import {
  skuSchema,
  type Inventory,
  type PrescriptionDraft,
  type PrescriptionQuote,
} from "../../../../packages/shared/operations";
import type { tenantDb } from "../../database";
import { kioskPurposeDenied } from "../kiosk-consent";

type Repo = ReturnType<typeof tenantDb>;
type Medicine = z.infer<typeof skuSchema>;
type CatalogRow = Omit<Medicine, "nti" | "scheduleH"> & { nti: number; scheduleH: number };
type ReviewRow = {
  patientId: string;
  patientName: string;
  profileAllergiesJson: string | null;
  revision: number;
  detailsJson: string;
  secret: string;
  ayushVersion: number | null;
  ayushNote: string | null;
};

export function recordedAllergies(...lists: readonly string[][]) {
  const entries = new Map<string, string>();
  for (const name of lists.flat()) {
    const trimmed = name.trim();
    if (trimmed) entries.set(trimmed.toLowerCase(), trimmed);
  }
  return [...entries.values()];
}

export function profileAllergies(raw: string | null) {
  return z.array(z.string()).parse(JSON.parse(raw ?? "[]"));
}

const isoBytes = new TextEncoder();
async function approvalCode(secret: string, data: unknown) {
  const key = await crypto.subtle.importKey(
    "raw", isoBytes.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, isoBytes.encode(JSON.stringify(data)));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function clinicalDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(date);
}

export async function reviewPrescription(
  db: Repo,
  doctor: Principal,
  draft: PrescriptionDraft,
  checkedAt: string,
  readBatches: (skuIds: string[]) => Promise<Inventory["batches"]>,
) {
  const row = await db.statement(
    `SELECT p.id AS patientId,p.name AS patientName,p.allergies_json AS profileAllergiesJson,
       r.revision,r.details_json AS detailsJson,k.secret,n.version AS ayushVersion,n.details_json AS ayushNote
     FROM encounters e
     JOIN consents c ON c.org_id=e.org_id AND c.encounter_id=e.id AND c.purpose='care' AND c.revoked_at IS NULL
     JOIN patients p ON p.org_id=e.org_id AND p.id=e.patient_id
     JOIN clinical_reviews r ON r.org_id=e.org_id AND r.encounter_id=e.id
       AND r.revision=(SELECT MAX(rr.revision) FROM clinical_reviews rr WHERE rr.org_id=e.org_id AND rr.encounter_id=e.id)
     JOIN clinical_quote_keys k ON k.org_id=e.org_id AND k.clinic_id=e.clinic_id
     LEFT JOIN ayush_case_notes n ON n.org_id=e.org_id AND n.clinic_id=e.clinic_id
       AND n.encounter_id=e.id AND n.practitioner_id=?
     WHERE e.org_id=:org AND e.clinic_id=? AND e.id=? AND e.status='reviewed'
       AND NOT ${kioskPurposeDenied("e", "pharmacy")}
       AND NOT EXISTS (SELECT 1 FROM encounter_permissions ep
         WHERE ep.org_id=e.org_id AND ep.encounter_id=e.id AND ep.purpose='pharmacy' AND ep.revoked_at IS NOT NULL)`,
    doctor.userId, doctor.clinicId, draft.encounterId,
  ).first<ReviewRow>();
  if (!row) throw new HTTPException(404, { message: "Reviewed encounter or pharmacy consent unavailable" });
  const context = row;
  const day = clinicalDay();
  if (draft.lines.some((line) => line.courseEnd < day))
    throw new HTTPException(400, { message: "Treatment course has ended" });
  const selected = draft.lines.map((line) => line.approvedSubstituteSkuId ?? line.skuId);
  if (new Set(selected).size !== selected.length)
    throw new HTTPException(400, { message: "Combine duplicate final medicine lines" });
  const skuIds = [...new Set([...selected, ...draft.lines.map((line) => line.skuId)])];
  const [{ results }, stock, verified] = await Promise.all([
    db.statement(
      `SELECT id,brand,salt,strength_mg AS strengthMg,form,nti,schedule_h AS scheduleH,gst_bps AS gstBps
       FROM sku WHERE org_id=:org AND id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(skuIds),
    ).all<CatalogRow>(),
    readBatches(skuIds),
    draft.lines.some((line) => line.approvedSubstituteSkuId)
      ? db.statement(
          `SELECT id,original_sku_id,substitute_sku_id,route,release_characteristics AS release,
             source_reference AS sourceReference,reviewed_at AS reviewedAt,excipients_json
           FROM verified_medicine_substitutions WHERE org_id=:org AND revoked_at IS NULL AND reviewed_at<=?
             AND original_sku_id IN (SELECT value FROM json_each(?))
             AND substitute_sku_id IN (SELECT value FROM json_each(?))`,
          new Date().toISOString(), JSON.stringify(skuIds), JSON.stringify(selected),
        ).all<{
          id: string;
          original_sku_id: string;
          substitute_sku_id: string;
          route: string;
          release: string;
          sourceReference: string;
          reviewedAt: string;
          excipients_json: string;
        }>()
      : { results: [] },
  ]);
  const catalog = new Map(results.map((row) => [row.id, {
    ...row, nti: Boolean(row.nti), scheduleH: Boolean(row.scheduleH),
  }]));
  const details = signedReviewDetailsSchema.parse(JSON.parse(context.detailsJson));
  const allergies = recordedAllergies(
    profileAllergies(context.profileAllergiesJson), details.allergies ?? [], draft.allergies,
  );
  const formulations = context.ayushNote
    ? ayushNoteSchema.parse(JSON.parse(context.ayushNote)).formulations.map(({ name }) => name)
    : [];
  const complementaryMedicines = recordedAllergies(details.complementaryMedicines ?? [], formulations);
  const warnings: string[] = [];
  const lines = draft.lines.map((line): PrescriptionQuote["lines"][number] => {
    const prescribedSku = catalog.get(line.skuId);
    const finalSku = catalog.get(line.approvedSubstituteSkuId ?? line.skuId);
    if (!prescribedSku || !finalSku)
      throw new HTTPException(400, { message: "Medicine is missing from the approved catalog" });
    const substituted = Boolean(line.approvedSubstituteSkuId);
    const evidenceRow = substituted ? verified.results.find((row) =>
      row.original_sku_id === prescribedSku.id && row.substitute_sku_id === finalSku.id
    ) : undefined;
    const excipients = evidenceRow ? z.array(z.string().trim().min(1)).max(80).parse(JSON.parse(evidenceRow.excipients_json)) : [];
    const activeEvidence = evidenceRow
      ? {
          id: evidenceRow.id,
          originalSkuId: evidenceRow.original_sku_id,
          substituteSkuId: evidenceRow.substitute_sku_id,
          route: evidenceRow.route,
          release: evidenceRow.release,
          excipients,
          sourceReference: evidenceRow.sourceReference,
          reviewedAt: evidenceRow.reviewedAt,
        }
      : undefined;
    const eligibility = substituted
      ? assessSubstitutionEligibility({
          original: prescribedSku,
          candidate: finalSku,
          allergies,
          activeEvidence,
        })
      : { eligible: true, reasonCode: null };
    if (
      substituted &&
      (eligibility.reasonCode === "NTI_RESTRICTED" ||
        eligibility.reasonCode === "DIFFERENT_COMPOSITION" ||
        eligibility.reasonCode === "WRONG_STRENGTH" ||
        eligibility.reasonCode === "WRONG_FORM" ||
        eligibility.reasonCode === "SCHEDULE_MISMATCH" ||
        eligibility.reasonCode === "RELEASE_MISMATCH")
    ) {
      throw new HTTPException(400, { message: "The selected substitution is not equivalent" });
    }
    if (eligibility.reasonCode === "UNVERIFIED_PAIR" || eligibility.reasonCode === "EVIDENCE_REVOKED") {
      throw new HTTPException(422, { message: "A reviewed catalogue record is required for this substitution" });
    }
    const evidence = evidenceRow;
    const excipientAllergy = eligibility.reasonCode === "EXCIPIENT_ALLERGY";

    const interactions = checkHerbDrugInteractions(
      [finalSku.salt, finalSku.brand], complementaryMedicines,
    );
    warnings.push(...interactions.map((interaction) =>
      `${interaction.severity}: ${interaction.allopathicDrug} / ${interaction.ayurvedicHerb}. ${interaction.clinicalRisk}`,
    ));
    const interactionBlock = interactions.some(({ severity }) =>
      severity === "CONTRAINDICATED" || severity === "HIGH_RISK",
    );
    function check(sku: Medicine) {
      const candidates = stock.filter((batch) => batch.skuId === sku.id);
      const plan = dispensingPlan({
        id: draft.encounterId, encounterId: draft.encounterId, patientId: context.patientId,
        patientName: context.patientName, clinicId: doctor.clinicId, signedBy: doctor.userId,
        signedAt: checkedAt, signatureHash: "", note: draft.note, allergies,
        reservationId: null, reservationExpiresAt: null, saleId: null,
        lines: [{ ...sku, ...line, id: draft.encounterId, skuId: sku.id }],
      }, { batches: candidates }, day);
      const cutoff = courseExpiryCutoff(line.courseEnd);
      const eligible = candidates.filter((batch) => batch.expiry >= cutoff && batch.available > 0);
      const eligibleUnits = eligible.reduce((sum, batch) => sum + batch.available, 0);
      return {
        total: plan.complete ? plan.totalPaise : null,
        eligibleUnits,
        overflow: eligible.length > 200,
        reason: plan.issues[0]?.reason ?? null,
      };
    }
    const final = check(finalSku);
    const allergyBlock = hasRecordedMedicineAllergy(allergies, finalSku);
    const blocked = excipientAllergy || allergyBlock || interactionBlock || final.overflow ||
      Boolean(final.reason && final.eligibleUnits >= line.units);
    const noEligibleStock = final.reason && final.eligibleUnits === 0 && !blocked;
    const hasUnreservedStock = stock.some((batch) => batch.skuId === finalSku.id && batch.available > 0);
    const reason = excipientAllergy
      ? "Recorded allergy matches a reviewed excipient"
      : interactionBlock
      ? "Recorded medicines require an updated clinical review"
      : noEligibleStock
        ? hasUnreservedStock
          ? "Clinic stock expires before course end + 14 days"
          : "The selected medicine is out of stock at this clinic"
        : final.reason;
    return {
      prescribedSku, finalSku, units: line.units,
      ...(evidence ? { substitutionEvidenceId: evidence.id } : {}),
      eligibleUnits: excipientAllergy || allergyBlock || interactionBlock ? 0 : final.eligibleUnits,
      blocked,
      reason,
      quotedTotalPaise: final.total,
      originalTotalPaise: substituted ? check(prescribedSku).total : final.total,
    };
  });
  const snapshot = {
    checkedAt, revision: context.revision, profileAllergiesJson: context.profileAllergiesJson,
    ayushVersion: context.ayushVersion ?? 0, draft, allergies, warnings: [...new Set(warnings)], lines,
  };
  const ready = lines.every((line) => !line.blocked && (line.reason === null || draft.unavailableReason));
  const approval = ready ? await approvalCode(context.secret, {
    orgId: doctor.orgId, clinicId: doctor.clinicId, actorId: doctor.userId, snapshot,
  }) : null;
  return { snapshot, approval };
}
