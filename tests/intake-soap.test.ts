import { expect, it } from "vitest";
import { prepareIntakeSoap } from "../packages/shared/clinical-soap";

it("quotes the intake complaint and leaves undocumented sections explicitly missing", () => {
  const intake = {
    id: "synthetic-encounter",
    createdAt: "2026-12-04T12:00:00.000Z",
    chiefComplaint: "No fever. Reports taking 500 mg yesterday.",
  };
  const draft = prepareIntakeSoap(intake);
  expect(draft.subjective).toEqual({
    text: intake.chiefComplaint,
    source: {
      encounterId: intake.id,
      recordedAt: intake.createdAt,
      field: "chiefComplaint",
    },
  });
  expect(draft.objective).toBeNull();
  expect(draft.assessment).toBeNull();
  expect(draft.plan).toBeNull();
  expect(draft.requiresClinicianReview).toBe(true);
});
