export function prepareIntakeSoap(encounter: {
  id: string;
  createdAt: string;
  chiefComplaint: string;
}) {
  return {
    subjective: encounter.chiefComplaint.trim()
      ? {
          text: encounter.chiefComplaint,
          source: {
            encounterId: encounter.id,
            recordedAt: encounter.createdAt,
            field: "chiefComplaint" as const,
          },
        }
      : null,
    objective: null,
    assessment: null,
    plan: null,
    requiresClinicianReview: true as const,
  };
}
