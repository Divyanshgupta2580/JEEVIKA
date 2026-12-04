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
export function inferReleaseProfile(label: string): string {
  const text = label.trim();
  if (/\b(?:SR|sustained[\s-]?release|prolonged[\s-]?release)\b/i.test(text)) {
    return "sustained";
  }
  if (/\b(?:ER|XR|XL|extended[\s-]?release)\b/i.test(text)) {
    return "extended";
  }
  if (/\b(?:CR|controlled[\s-]?release)\b/i.test(text)) {
    return "controlled";
  }
  if (/\b(?:MR|modified[\s-]?release)\b/i.test(text)) {
    return "modified";
  }
  if (/\b(?:DR|EC|enteric[\s-]?coated|delayed[\s-]?release)\b/i.test(text)) {
    return "delayed";
  }
  return "immediate";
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
  if (
    normalizeComposition(original.salt) !== normalizeComposition(candidate.salt)
  ) {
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
  if (originalRelease !== candidateRelease) {
    return { eligible: false, reasonCode: "RELEASE_MISMATCH" };
  }
  if (activeEvidence) {
    const evidenceRelease = inferReleaseProfile(activeEvidence.release);
    if (
      evidenceRelease !== "immediate" &&
      originalRelease !== "immediate" &&
      evidenceRelease !== originalRelease
    ) {
      return { eligible: false, reasonCode: "RELEASE_MISMATCH" };
    }
    if (
      /\bimmediate[\s-]?release\b/i.test(activeEvidence.release) &&
      (originalRelease !== "immediate" || candidateRelease !== "immediate")
    ) {
      return { eligible: false, reasonCode: "RELEASE_MISMATCH" };
    }
  }

  if (!activeEvidence) {
    return {
      eligible: false,
      reasonCode: revokedEvidenceExists
        ? "EVIDENCE_REVOKED"
        : "UNVERIFIED_PAIR",
    };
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
