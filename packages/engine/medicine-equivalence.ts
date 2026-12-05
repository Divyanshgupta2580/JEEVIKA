import { hasRecordedMedicineAllergy } from "./dispensing";

export type RejectionReasonCode =
  | "DIFFERENT_COMPOSITION"
  | "WRONG_STRENGTH"
  | "WRONG_FORM"
  | "RELEASE_MISMATCH"
  | "NTI_RESTRICTED"
  | "SCHEDULE_MISMATCH"
  | "ALLERGY_CONFLICT"
  | "EXCIPIENT_ALLERGY"
  | "UNVERIFIED_PAIR"
  | "EVIDENCE_REVOKED"
  | "INSUFFICIENT_STOCK"
  | "EXPIRY_BEFORE_COURSE_BUFFER";

export type EquivalenceSku = {
  id: string;
  brand: string;
  salt: string;
  strengthMg: number;
  form: "tablet" | "capsule";
  nti: boolean;
  scheduleH: boolean;
};

export type SubstitutionEvidenceRecord = {
  id: string;
  originalSkuId: string;
  substituteSkuId: string;
  route: string;
  release: string;
  excipients: readonly string[];
  sourceReference: string;
  reviewedAt: string;
  revokedAt?: string | null;
};

/**
 * Normalizes single and combination salt compositions for order-independent comparison.
 */
export function normalizeComposition(salt: string): string {
  return salt
    .split(/[+/]/)
    .map((part) => part.trim().toLowerCase().replace(/\s+/g, " "))
    .filter(Boolean)
    .sort()
    .join(" + ");
}

/**
 * Infers dosage release class from brand suffixes or explicit catalogue release strings.
 */
export function inferReleaseProfile(label: string): string | null {
  const releaseLabels = [
    ["immediate", /\b(?:IR|immediate[\s-]?release)\b/i],
    ["sustained", /\b(?:SR|sustained[\s-]?release|prolonged[\s-]?release)\b/i],
    ["extended", /\b(?:ER|XR|XL|extended[\s-]?release)\b/i],
    ["controlled", /\b(?:CR|controlled[\s-]?release)\b/i],
    ["modified", /\b(?:MR|modified[\s-]?release)\b/i],
    ["delayed", /\b(?:DR|EC|enteric[\s-]?coated|delayed[\s-]?release)\b/i],
  ] as const;
  const matches = releaseLabels.filter(([, pattern]) => pattern.test(label));
  if (matches.length > 1) return null;
  return matches[0]?.[0] ?? "immediate";
}

/**
 * Deterministically evaluates clinical & catalogue substitution eligibility for an SKU pair.
 */
export function assessSubstitutionEligibility(params: {
  original: EquivalenceSku;
  candidate: EquivalenceSku;
  allergies: readonly string[];
  activeEvidence?: SubstitutionEvidenceRecord;
  revokedEvidenceExists?: boolean;
}): { eligible: boolean; reasonCode: RejectionReasonCode | null } {
  const {
    original,
    candidate,
    allergies,
    activeEvidence,
    revokedEvidenceExists,
  } = params;

  if (original.id === candidate.id) {
    return { eligible: true, reasonCode: null };
  }
  if (original.nti || candidate.nti) {
    return { eligible: false, reasonCode: "NTI_RESTRICTED" };
  }
  const composition = normalizeComposition(original.salt);
  if (composition !== normalizeComposition(candidate.salt)) {
    return { eligible: false, reasonCode: "DIFFERENT_COMPOSITION" };
  }
  if (original.strengthMg !== candidate.strengthMg) {
    return { eligible: false, reasonCode: "WRONG_STRENGTH" };
  }
  if (original.form !== candidate.form) {
    return { eligible: false, reasonCode: "WRONG_FORM" };
  }
  if (original.scheduleH !== candidate.scheduleH) {
    return { eligible: false, reasonCode: "SCHEDULE_MISMATCH" };
  }

  const originalRelease = inferReleaseProfile(original.brand);
  const candidateRelease = inferReleaseProfile(candidate.brand);
  if (!originalRelease || originalRelease !== candidateRelease) {
    return { eligible: false, reasonCode: "RELEASE_MISMATCH" };
  }
  if (!activeEvidence) {
    return {
      eligible: false,
      reasonCode: revokedEvidenceExists
        ? "EVIDENCE_REVOKED"
        : "UNVERIFIED_PAIR",
    };
  }
  if (
    !composition ||
    composition.includes(" + ") ||
    activeEvidence.originalSkuId !== original.id ||
    activeEvidence.substituteSkuId !== candidate.id ||
    !["oral", "po"].includes(activeEvidence.route.trim().toLowerCase()) ||
    !activeEvidence.sourceReference.trim() ||
    !Number.isFinite(Date.parse(activeEvidence.reviewedAt)) ||
    activeEvidence.excipients.length === 0 ||
    activeEvidence.excipients.some((name) =>
      /^(?:unknown|unspecified|incomplete|not listed|not available|n\/?a|none)?$/i.test(
        name.trim(),
      ),
    )
  ) {
    return { eligible: false, reasonCode: "UNVERIFIED_PAIR" };
  }
  if (activeEvidence.revokedAt) {
    return { eligible: false, reasonCode: "EVIDENCE_REVOKED" };
  }
  const declaredRelease = activeEvidence.release
    .trim()
    .toLowerCase()
    .replace(/[ -]release$/, "");
  if (declaredRelease !== originalRelease) {
    return { eligible: false, reasonCode: "RELEASE_MISMATCH" };
  }

  if (hasRecordedMedicineAllergy(allergies, candidate)) {
    return { eligible: false, reasonCode: "ALLERGY_CONFLICT" };
  }
  const excipientMatch = activeEvidence.excipients.some((name) =>
    allergies.some(
      (allergy) => allergy.trim().toLowerCase() === name.trim().toLowerCase(),
    ),
  );
  if (excipientMatch) {
    return { eligible: false, reasonCode: "EXCIPIENT_ALLERGY" };
  }

  return { eligible: true, reasonCode: null };
}
