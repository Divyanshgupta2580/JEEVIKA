/**
 * Jeevika Vitalis — Longevity, Preventive Health & Healthspan Intelligence
 * Backend Module Routes (/api/v1/vitalis)
 * 
 * Implements deterministic safety, healthspan scoring, questionnaire branching,
 * biomarker intelligence, wearable sync, exercise/nutrition plans, and doctor summary export.
 */

import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  vitalisSafetyGate,
  vitalisExerciseProgression,
  vitalisHealthspanIndex,
  vitalisBiomarkerTrends,
  vitalisRecommendationSelector,
  evaluateVO2maxRecord,
  vitalisRollingBaseline,
  vitalisSleepRegularity,
  vitalisDailyReadiness,
  vitalisFunctionalCapacity,
  vitalisIngestAndDeduplicate,
  vitalisPreventiveEligibility,
  vitalisBehaviorSimulator,
} from "../../../../packages/engine";
import { vitalisObservationSchema, vitalisProfileSchema } from "../../../../packages/shared/vitalis_contracts";
import type { Env } from "../../index";
import {
  VitalisProfile,
  VitalisConsent,
  VitalisAssessment,
  VitalisObservation,
  VitalisDoctorSummary,
} from "../../../../packages/shared/vitalis_contracts";

export const vitalisRouter = new Hono<{ Bindings: Env }>();

async function parseVitalisBody<T extends z.ZodType>(
  c: Context,
  schema: T,
  allowEmpty = false,
): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    const text = await c.req.text();
    if (!text.trim() && allowEmpty) raw = {};
    else raw = JSON.parse(text);
  } catch {
    throw new HTTPException(400, { message: "Invalid JSON payload" });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new HTTPException(400, {
      message: "Invalid Vitalis request payload",
    });
  }
  return parsed.data;
}

type VitalisContext = Context<{ Bindings: Env }>;

// Standalone synthetic demo storage. Durable patient data uses the authenticated companion routes.
const store = {
  profiles: new Map<string, VitalisProfile>(),
  consents: new Map<string, VitalisConsent>(),
  assessments: new Map<string, VitalisAssessment>(),
  observations: new Map<string, VitalisObservation[]>(),
  goals: new Map<string, any[]>(),
  summaries: new Map<string, VitalisDoctorSummary>(),
  auditLogs: [] as Array<{ patientId: string; action: string; timestamp: string; details: any }>,
};

const seedNow = new Date().toISOString();
store.observations.set("test_patient_001", [
  {
    id: "obs_tp1_hpi_pa",
    patientId: "test_patient_001",
    metricCode: "hpi_physical_activity",
    metricName: "Physical Activity HPI",
    valueNumeric: 78,
    unit: "score",
    observedStartUtc: seedNow,
    ianaTimezone: "Asia/Kolkata",
    sourceType: "lab_measured",
    sourceId: "lab_test",
    quality: "verified",
    isAbnormal: false,
  },
  {
    id: "obs_tp1_hpi_sm",
    patientId: "test_patient_001",
    metricCode: "hpi_strength_mobility",
    metricName: "Strength Mobility HPI",
    valueNumeric: 72,
    unit: "score",
    observedStartUtc: seedNow,
    ianaTimezone: "Asia/Kolkata",
    sourceType: "lab_measured",
    sourceId: "lab_test",
    quality: "verified",
    isAbnormal: false,
  },
  {
    id: "obs_tp1_hpi_sr",
    patientId: "test_patient_001",
    metricCode: "hpi_sleep_recovery",
    metricName: "Sleep Recovery HPI",
    valueNumeric: 80,
    unit: "score",
    observedStartUtc: seedNow,
    ianaTimezone: "Asia/Kolkata",
    sourceType: "lab_measured",
    sourceId: "lab_test",
    quality: "verified",
    isAbnormal: false,
  },
  {
    id: "obs_tp1_hpi_ch",
    patientId: "test_patient_001",
    metricCode: "hpi_cardio_health",
    metricName: "Cardio Health HPI",
    valueNumeric: 75,
    unit: "score",
    observedStartUtc: seedNow,
    ianaTimezone: "Asia/Kolkata",
    sourceType: "lab_measured",
    sourceId: "lab_test",
    quality: "verified",
    isAbnormal: false,
  },
  {
    id: "obs_tp1_hpi_mh",
    patientId: "test_patient_001",
    metricCode: "hpi_metabolic_health",
    metricName: "Metabolic Health HPI",
    valueNumeric: 70,
    unit: "score",
    observedStartUtc: seedNow,
    ianaTimezone: "Asia/Kolkata",
    sourceType: "lab_measured",
    sourceId: "lab_test",
    quality: "verified",
    isAbnormal: false,
  },
]);

function getPatientId(c: VitalisContext): string {
  const header = c.req.header("X-Patient-Id") || c.req.header("x-patient-id");
  if (header) return header;
  const auth = c.req.header("Authorization");
  if (auth && auth.startsWith("Bearer ")) {
    return "pat_" + auth.slice(7, 19).replace(/[^a-zA-Z0-9]/g, "");
  }
  return "demo_patient_vitalis";
}

function audit(patientId: string, action: string, details: any = {}) {
  store.auditLogs.push({
    patientId,
    action,
    timestamp: new Date().toISOString(),
    details,
  });
}

const HPI_DOMAINS = [
  "physical_activity", "strength_mobility", "sleep_recovery", "nutrition_quality",
  "cardio_health", "metabolic_health", "preventive_care", "psychosocial_wellbeing",
] as const;

function latestUsableValue(patientId: string, metricCode: string): number | undefined {
  const freshnessCutoff = Date.now() - 45 * 24 * 60 * 60 * 1000;
  return (store.observations.get(patientId) ?? [])
    .filter((observation) => observation.metricCode === metricCode && observation.quality !== "quarantined" && (observation.quality === "verified" || (observation.sourceType === "patient_reported" && observation.quality === "unverified")) && Number.isFinite(Date.parse(observation.observedStartUtc)) && Date.parse(observation.observedStartUtc) >= freshnessCutoff)
    .sort((a, b) => b.observedStartUtc.localeCompare(a.observedStartUtc))[0]?.valueNumeric;
}

function computeHealthspanIndex(patientId: string) {
  const observations = store.observations.get(patientId) ?? [];
  const now = Date.now();
  const freshnessCutoff = now - 45 * 24 * 60 * 60 * 1000;
  const isRecent = (observedStartUtc: string) => {
    const observedAt = Date.parse(observedStartUtc);
    return Number.isFinite(observedAt) && observedAt >= freshnessCutoff && observedAt <= now;
  };
  const domains: Record<string, { score: number | null; observed: boolean; provenance?: "verified" | "self_reported"; rawMetricSummary?: string }> = {};
  for (const domain of HPI_DOMAINS) {
    const score = observations
      .filter((observation) => observation.metricCode === `hpi_${domain}` && observation.quality === "verified" && isRecent(observation.observedStartUtc))
      .sort((a, b) => b.observedStartUtc.localeCompare(a.observedStartUtc))[0]?.valueNumeric;
    const isValid = score !== undefined && score >= 0 && score <= 100;
    domains[domain] = { score: isValid ? score : null, observed: isValid };
  }

  const latestHabit = (metricCode: string) => observations
    .filter((observation) => observation.metricCode === metricCode && observation.quality !== "quarantined" && (observation.sourceType === "patient_reported" || observation.quality === "verified"))
    .sort((a, b) => b.observedStartUtc.localeCompare(a.observedStartUtc))[0];
  const addHabitDomain = (domain: "physical_activity" | "strength_mobility" | "sleep_recovery", metricCode: string, score: (value: number) => number, summary: (value: number) => string) => {
    if (domains[domain]?.observed) return;
    const observation = latestHabit(metricCode);
    if (!observation || !isRecent(observation.observedStartUtc)) return;
    if (observation.sourceType !== "patient_reported" && observation.quality !== "verified") return;
    if (observation.valueNumeric < 0) return;
    domains[domain] = {
      score: Math.max(0, Math.min(100, Math.round(score(observation.valueNumeric)))),
      observed: true,
      provenance: observation.sourceType === "patient_reported" ? "self_reported" : "verified",
      rawMetricSummary: `${observation.sourceType === "patient_reported" ? "Self-reported" : "Verified"}: ${summary(observation.valueNumeric)}.`,
    };
  };
  addHabitDomain("physical_activity", "weekly_activity_minutes", (minutes) => minutes / 150 * 100, (minutes) => `${Math.round(minutes)} minutes of activity in the last week, scaled to the 150-minute reference goal`);
  addHabitDomain("strength_mobility", "weekly_strength_sessions", (sessions) => sessions / 2 * 100, (sessions) => `${Math.round(sessions)} strength sessions in the last week, scaled to a two-session reference goal`);
  addHabitDomain("sleep_recovery", "sleep_hours_average", (hours) => 100 - Math.abs(hours - 8) * 15, (hours) => `${hours.toFixed(1)} reported average sleep hours per night, scaled around an 8-hour reference goal`);
  return vitalisHealthspanIndex({ domains });
}

// ----------------------------------------------------
// 1. Overview & Dashboard Status
// ----------------------------------------------------
vitalisRouter.get("/overview", async (c) => {
  const patientId = getPatientId(c);
  let profile = store.profiles.get(patientId);
  if (!profile) {
    profile = {
      patientId,
      yearOfBirth: 1978,
      sex: "MALE",
      heightCm: 172,
      weightKg: 78,
      diagnosedConditions: ["Pre-diabetes"],
      medications: ["Metformin 500mg"],
      allergies: [],
      dietPreference: "vegetarian",
      activityLimitations: [],
      goals: ["cardio", "metabolic"],
      smokingStatus: "never",
      alcoholIntake: "none",
      clinicianRestrictedExertion: false,
      onboardingVersion: "2026.1",
    };
    store.profiles.set(patientId, profile);
  }

  const hpi = computeHealthspanIndex(patientId);

  const recs = vitalisRecommendationSelector({
    age: 2026 - profile.yearOfBirth,
    sex: profile.sex,
    diagnosedConditions: profile.diagnosedConditions,
    medications: profile.medications,
    dietPreference: profile.dietPreference,
    clinicianRestrictedExertion: profile.clinicianRestrictedExertion,
    primaryGoals: profile.goals,
  });

  return c.json({
    data: {
      profile,
      healthspanIndex: hpi,
      topRecommendations: recs.recommendedActions.slice(0, 3),
      dataCoverage: hpi.coverage,
      lastSyncTimestamp: new Date().toISOString(),
      syntheticDemo: true,
    },
    meta: {
      generatedAt: new Date().toISOString(),
      algorithmVersion: "V1-HPI-2026.1",
    },
    warnings: [],
  });
});

// ----------------------------------------------------
// 2. Profile Management
// ----------------------------------------------------
vitalisRouter.get("/profile", async (c) => {
  const patientId = getPatientId(c);
  let profile = store.profiles.get(patientId);
  if (!profile) {
    profile = {
      patientId,
      yearOfBirth: 1985,
      sex: "OTHER",
      diagnosedConditions: [],
      medications: [],
      allergies: [],
      dietPreference: "vegetarian",
      activityLimitations: [],
      goals: ["energy", "sleep"],
      smokingStatus: "never",
      alcoholIntake: "none",
      clinicianRestrictedExertion: false,
      onboardingVersion: "2026.1",
    };
    store.profiles.set(patientId, profile);
  }
  return c.json({ data: profile });
});

vitalisRouter.put("/profile", async (c) => {
  const patientId = getPatientId(c);
  const body = await c.req.json();
  const parsed = vitalisProfileSchema.safeParse({ ...body, patientId });
  if (!parsed.success) {
    return c.json({ error: "Invalid Vitalis profile", details: parsed.error.flatten() }, 400);
  }
  const updated: VitalisProfile = {
    ...parsed.data,
    patientId,
    updatedAt: new Date().toISOString(),
  };
  store.profiles.set(patientId, updated);
  audit(patientId, "PROFILE_UPDATED", { yearOfBirth: updated.yearOfBirth });
  return c.json({ data: updated });
});

vitalisRouter.post("/observations", async (c) => {
  const patientId = getPatientId(c);
  const body = await c.req.json();
  const records: unknown[] = Array.isArray(body) ? body : [body];
  if (records.length < 1 || records.length > 32) {
    return c.json({ error: "An observation batch must contain between 1 and 32 records" }, 400);
  }
  const parsed = records.map((record) => vitalisObservationSchema.safeParse(
    record !== null && typeof record === "object" ? { ...record, patientId } : record,
  ));
  const invalid = parsed.find((result) => !result.success);
  if (invalid && !invalid.success) {
    return c.json({ error: "Invalid observation batch", details: invalid.error.flatten() }, 400);
  }
  const observations = parsed.map((result) => result.success ? result.data : null).filter((item): item is VitalisObservation => item !== null);
  const checkInRanges: Record<string, { min: number; max: number }> = {
    weekly_activity_minutes: { min: 0, max: 1680 },
    weekly_strength_sessions: { min: 0, max: 7 },
    sleep_hours_average: { min: 0, max: 24 },
    activity_adherence_percent: { min: 0, max: 100 },
    fatigue_rating: { min: 0, max: 10 },
    exercise_symptoms_reported: { min: 0, max: 1 },
  };
  const checkInCodes = Object.keys(checkInRanges);
  const includedCodes = new Set(observations.map((observation) => observation.metricCode));
  if (observations.length !== checkInCodes.length || includedCodes.size !== checkInCodes.length || checkInCodes.some((code) => !includedCodes.has(code)) || observations.some((observation) => {
    const range = checkInRanges[observation.metricCode];
    return !range || observation.sourceType !== "patient_reported" || observation.quality !== "unverified" || observation.valueNumeric < range.min || observation.valueNumeric > range.max;
  })) {
    return c.json({ error: "Only bounded, unverified patient behavior check-ins are accepted by this endpoint" }, 400);
  }

  const current = store.observations.get(patientId) ?? [];
  store.observations.set(patientId, [
    ...current.filter((item) => !observations.some((observation) => observation.id === item.id)),
    ...observations,
  ]);
  audit(patientId, "OBSERVATION_RECORDED", { count: observations.length, source: observations[0]?.sourceId });
  return c.json({ data: observations, storage: "in_memory_demo" }, 201);
});

// ----------------------------------------------------
// 3. Adaptive Questionnaire (Q01-Q40)
// ----------------------------------------------------
vitalisRouter.get("/questionnaire", async (c) => {
  const questions = [
    { questionId: "Q01", section: "demographics", prompt: "Year of birth or date of birth?", type: "number", required: true },
    { questionId: "Q02", section: "anthropometrics", prompt: "Height (cm), weight (kg), and waist circumference?", type: "text", required: false },
    { questionId: "Q03", section: "goals", prompt: "Primary healthspan goals?", type: "multi", options: ["energy", "strength", "sleep", "cardio", "mobility", "metabolic", "preventive"], required: true },
    { questionId: "Q04", section: "conditions", prompt: "Diagnosed medical conditions?", type: "multi", options: ["diabetes", "hypertension", "cardiovascular", "ckd", "liver", "none", "unsure"], required: true },
    { questionId: "Q05", section: "medications", prompt: "Current daily medicines and supplements?", type: "text", required: false },
    { questionId: "Q08", section: "nutrition", prompt: "Primary dietary pattern?", type: "single", options: ["vegetarian", "vegan", "eggetarian", "mixed"], required: true },
    { questionId: "Q14", section: "physical_activity", prompt: "Weekly exercise days (0-7)?", type: "number", required: true },
    { questionId: "Q18", section: "safety_triage", prompt: "Any chest discomfort, unusual breathlessness, or dizziness during exertion?", type: "boolean", required: true },
    { questionId: "Q19", section: "safety_triage", prompt: "Has a doctor or clinician restricted vigorous physical activity?", type: "boolean", required: true },
    { questionId: "Q20", section: "sleep", prompt: "Typical nightly sleep duration (hours)?", type: "number", required: true },
    { questionId: "Q23", section: "sleep", prompt: "Observed loud snoring, gasping, or pauses in breathing during sleep?", type: "boolean", required: false },
    { questionId: "Q30", section: "functional", prompt: "Number of falls experienced in the past year?", type: "number", required: false },
    { questionId: "Q38", section: "urgent_safety", prompt: "Are you experiencing chest tightness, fainting, or acute severe pain right now?", type: "boolean", required: true },
    { questionId: "Q39", section: "consent", prompt: "Consent to connect wearable activity & recovery telemetry?", type: "boolean", required: true },
    { questionId: "Q40", section: "consent", prompt: "Consent to generate doctor-ready longitudinal summaries?", type: "boolean", required: true },
  ];

  return c.json({ data: questions, meta: { totalQuestions: questions.length, version: "1.0" } });
});

vitalisRouter.post("/assessments", async (c) => {
  await parseVitalisBody(
    c,
    z.strictObject({
      questionnaireVersion: z.string().min(1).max(40).optional(),
    }),
    true,
  );
  const patientId = getPatientId(c);
  const id = `asmt_${crypto.randomUUID().slice(0, 8)}`;
  const assessment: VitalisAssessment = {
    id,
    patientId,
    questionnaireVersion: "1.0",
    status: "in_progress",
    answers: {},
    resultCategory: "wellness_plan_available",
    triageNotes: [],
    startedAt: new Date().toISOString(),
  };
  store.assessments.set(id, assessment);
  audit(patientId, "ASSESSMENT_STARTED", { id });
  return c.json({ data: assessment });
});

vitalisRouter.patch("/assessments/:id/answers", async (c) => {
  const id = c.req.param("id");
  const body = await parseVitalisBody(
    c,
    z.object({ answers: z.record(z.string(), z.unknown()) }),
  );
  const assessment = store.assessments.get(id);
  if (!assessment) return c.json({ error: "Assessment not found" }, 404);

  assessment.answers = { ...assessment.answers, ...body.answers };
  store.assessments.set(id, assessment);
  return c.json({ data: assessment });
});

vitalisRouter.post("/assessments/:id/complete", async (c) => {
  const id = c.req.param("id");
  const assessment = store.assessments.get(id);
  if (!assessment) return c.json({ error: "Assessment not found" }, 404);

  // Run V0 Safety Gate on answers
  const safety = vitalisSafetyGate({
    symptoms: {
      chestPain: assessment.answers["Q38"] === true || assessment.answers["Q18"] === true,
      fainting: assessment.answers["fainting"] === true,
    },
    diagnosedConditions: Array.isArray(assessment.answers["Q04"]) ? assessment.answers["Q04"] : [],
    clinicianRestrictedExertion: assessment.answers["Q19"] === true,
  });

  assessment.status = "completed";
  assessment.completedAt = new Date().toISOString();
  if (safety.decision === "URGENT_EVALUATION") {
    assessment.resultCategory = "urgent_evaluation";
    assessment.triageNotes = [safety.reason, safety.emergencyGuidance || ""];
  } else if (safety.decision === "BLOCKED" || safety.decision === "CLINICIAN_REVIEW") {
    assessment.resultCategory = "clinician_review";
    assessment.triageNotes = [safety.reason];
  } else {
    assessment.resultCategory = "wellness_plan_available";
  }

  store.assessments.set(id, assessment);
  audit(assessment.patientId, "ASSESSMENT_COMPLETED", { resultCategory: assessment.resultCategory });

  return c.json({ data: assessment, safety });
});

// ----------------------------------------------------
// 4. Biomarkers & Observations
// ----------------------------------------------------
vitalisRouter.get("/biomarkers/trends", async (c) => {
  const patientId = getPatientId(c);
  // Default synthetic longitudinal history for demo Persona A
  const hba1cPoints = [
    { dateUtc: "2025-10-15T09:00:00Z", value: 5.7, unit: "%" },
    { dateUtc: "2026-03-10T09:00:00Z", value: 5.9, unit: "%" },
    { dateUtc: "2026-08-20T09:00:00Z", value: 6.1, unit: "%" },
  ];

  const trend = vitalisBiomarkerTrends("hba1c", hba1cPoints);
  return c.json({ data: trend });
});

// ----------------------------------------------------
// 5. Cardiorespiratory Fitness & VO2max
// ----------------------------------------------------
vitalisRouter.get("/fitness/cardio", async (c) => {
  const record = {
    vo2MaxMlKgMin: 38.5,
    recordedDate: "2026-10-12",
    sourceType: "wearable_estimated" as const,
    device: "Apple Watch Series 9",
    method: "Submaximal GPS Outdoor Walk Estimation",
    uncertaintyMargin: 2.5,
  };

  const evalResult = evaluateVO2maxRecord(record, 48);
  return c.json({ data: evalResult });
});

// ----------------------------------------------------
// 6. Wearables & Telemetry Baselines
// ----------------------------------------------------
vitalisRouter.get("/wearables/connections", async (c) => {
  const patientId = getPatientId(c);
  return c.json({
    data: {
      patientId,
      appleHealthConnected: true,
      healthConnectConnected: false,
      lastSyncTime: new Date().toISOString(),
      syncedMetrics: ["steps", "resting_hr", "hrv_rmssd", "sleep_intervals"],
      isSyntheticDemo: true,
    },
  });
});

vitalisRouter.post("/wearables/sync", async (c) => {
  const patientId = getPatientId(c);
  const body = await parseVitalisBody(
    c,
    z.object({
      samples: z.array(z.record(z.string(), z.unknown())),
    }),
  );
  const result = vitalisIngestAndDeduplicate(
    body.samples as unknown as Parameters<typeof vitalisIngestAndDeduplicate>[0],
  );
  audit(patientId, "WEARABLES_SYNCED", { sampleCount: result.deduplicatedSamples.length });
  return c.json({ data: result });
});

vitalisRouter.get("/readiness", async (c) => {
  const readiness = vitalisDailyReadiness({
    hrvZScore: 0.4,
    restingHrZScore: -0.2,
    sleepEfficiencyPercent: 86,
    sleepRegularityScore: 82,
    subjectiveFatigue: 3,
  });
  return c.json({ data: readiness });
});

vitalisRouter.get("/healthspan-index", async (c) => {
  const hpi = computeHealthspanIndex(getPatientId(c));
  return c.json({ data: hpi });
});

// ----------------------------------------------------
// 7. Activity & Nutrition Plans
// ----------------------------------------------------
vitalisRouter.get("/plans/exercise", async (c) => {
  const patientId = getPatientId(c);
  const profile = store.profiles.get(patientId);
  const observedWeeklyMinutes = latestUsableValue(patientId, "weekly_activity_minutes");
  const observedAdherence = latestUsableValue(patientId, "activity_adherence_percent");
  const observedFatigue = latestUsableValue(patientId, "fatigue_rating");
  const observedSymptoms = latestUsableValue(patientId, "exercise_symptoms_reported");
  const hasActivityBaseline = observedWeeklyMinutes !== undefined;
  const progression = vitalisExerciseProgression({
    currentWeeklyMinutes: Math.max(0, Math.round(observedWeeklyMinutes ?? 0)),
    adherencePercentage: Math.max(0, Math.min(100, observedAdherence ?? 0)),
    recentFatigueRating: Math.max(0, Math.min(10, observedFatigue ?? 5)),
    symptomsReported: observedSymptoms === 1,
    clinicianRestricted: profile?.clinicianRestrictedExertion ?? false,
    hasCardiovascularCondition: (profile?.diagnosedConditions ?? []).some((condition) =>
      /cardio|heart|coronary|hypertension/i.test(condition),
    ),
  });
  const plan = {
    id: "plan_ex_01",
    patientId,
    weeklyAerobicMinutesTarget: progression.nextTargetMinutes,
    weeklyStrengthSessionsTarget: latestUsableValue(patientId, "weekly_strength_sessions") ?? 0,
    recommendedActivities: hasActivityBaseline ? ["Walking", "Strength and mobility"] : [],
    contraindicatedActivities: ["Unsupervised HIIT 4x4"],
    intensityLevel: progression.intensityCap,
    yogaAndMobilityRoutine: [
      { pose: "Sukhasana (Easy Pose & Breath)", asana: "Sukhasana (Easy Pose)", durationMinutes: 5, durationMins: 5, benefit: "Calms sympathetic tone, optimizes parasympathetic baseline", focus: "Calms sympathetic tone, optimizes parasympathetic baseline", contraindications: ["Acute knee injury (sit elevated on cushion)"] },
      { pose: "Balasana (Child's Pose)", asana: "Balasana (Child's Pose)", durationMinutes: 4, durationMins: 4, benefit: "Spinal decompression and restorative hip relaxation", focus: "Spinal decompression and restorative hip relaxation", contraindications: ["Severe knee joint injury"] },
      { pose: "Marjaryasana-Bitilasana (Cat-Cow)", asana: "Cat-Cow Dynamic Breath", durationMinutes: 4, durationMins: 4, benefit: "Mobilizes vertebral segments and stimulates core circulation", focus: "Mobilizes vertebral segments and stimulates core circulation", contraindications: ["Acute wrist inflammation"] },
      { pose: "Tadasana (Mountain Pose Grounding)", asana: "Tadasana (Mountain Pose)", durationMinutes: 3, durationMins: 3, benefit: "Postural alignment and proprioceptive neuromuscular stability", focus: "Postural alignment and proprioceptive neuromuscular stability", contraindications: ["Acute vertigo"] },
      { pose: "Setu Bandhasana (Supported Bridge)", asana: "Setu Bandhasana (Bridge Pose)", durationMinutes: 4, durationMins: 4, benefit: "Strengthens posterior chain and expands thoracic capacity", focus: "Strengthens posterior chain and expands thoracic capacity", contraindications: ["Acute cervical spine injury"] },
      { pose: "Viparita Karani (Legs-Up-The-Wall)", asana: "Viparita Karani", durationMinutes: 5, durationMins: 5, benefit: "Enhances lower limb venous drainage and lowers resting heart rate", focus: "Enhances lower limb venous drainage and lowers resting heart rate", contraindications: ["Glaucoma", "Uncontrolled hypertension"] },
      { pose: "Virabhadrasana II (Warrior II)", asana: "Virabhadrasana II", durationMinutes: 4, durationMins: 4, benefit: "Isometric hip and quadriceps endurance for functional longevity", focus: "Isometric hip and quadriceps endurance for functional longevity", contraindications: ["Acute hip bursitis"] },
      { pose: "Nadi Shodhana (Alternate Nostril Breath)", asana: "Nadi Shodhana", durationMinutes: 5, durationMins: 5, benefit: "Autonomic nervous balance and blood pressure stabilization", focus: "Autonomic nervous balance and blood pressure stabilization", contraindications: ["Severe nasal blockage"] },
      { pose: "Savasana (Supported Corpse Pose)", asana: "Savasana (Corpse Pose)", durationMinutes: 6, durationMins: 6, benefit: "Full systemic neuro-muscular recovery and cortisol reduction", focus: "Full systemic neuro-muscular recovery and cortisol reduction", contraindications: ["Third trimester supine hypotensive syndrome"] },
    ],
    policyVersion: "V3-EX-2026.1",
    progressionAction: hasActivityBaseline ? progression.action : "COLLECT_BASELINE",
    safetyStatus: !hasActivityBaseline ? "INSUFFICIENT_DATA" : progression.action === "CLINICAL_HOLD" ? "REVIEW" : "ALLOWED",
    safetyNotes: [hasActivityBaseline ? progression.reason : "No recent weekly activity baseline is available. Record a healthspan check-in or connect a trusted activity-data source before progression can be recommended."],
    syntheticDemo: true,
  };
  return c.json({ data: plan });
});

vitalisRouter.get("/plans/nutrition", async (c) => {
  const patientId = getPatientId(c);
  const plan = {
    id: "plan_nut_01",
    patientId,
    dietPreference: "vegetarian",
    keyFoods: [
      { foodName: "Moong & Chana Dal", hindiName: "मूंग व चना दाल", category: "Pulses", proteinGramsPer100g: 24, fiberGramsPer100g: 16, benefits: "High satiety, slow glycemic release" },
      { foodName: "Roasted Makhana", hindiName: "मखाना", category: "Snacks", proteinGramsPer100g: 9.7, fiberGramsPer100g: 14.5, benefits: "Low glycemic index, rich in magnesium" },
      { foodName: "Desi Curd / Dahi", hindiName: "दही", category: "Fermented Dairy", proteinGramsPer100g: 11, fiberGramsPer100g: 0, benefits: "Probiotic gut microbiome diversity" },
      { foodName: "Palak (Spinach)", hindiName: "पालक", category: "Greens", proteinGramsPer100g: 2.9, fiberGramsPer100g: 2.2, benefits: "Rich in folate and natural nitrates" },
    ],
    exclusions: ["Excess refined sugars", "Deep-fried savories"],
    guidelines: [
      "Aim for 20g protein per main meal using combinations of dal and paneer/tofu.",
      "Incorporate whole grains like bajra, jowar, or ragi to increase dietary fiber.",
    ],
    herbalCautionNotes: [
      "Ashwagandha and herbal decoctions have variable liver/thyroid interactions; use only after clinician review.",
    ],
  };
  return c.json({ data: plan });
});

vitalisRouter.get("/recommendations", async (c) => {
  const patientId = getPatientId(c);
  const profile = store.profiles.get(patientId) || {
    patientId,
    yearOfBirth: 1978,
    sex: "MALE",
    diagnosedConditions: ["Pre-diabetes"],
    medications: [],
    dietPreference: "vegetarian",
    clinicianRestrictedExertion: false,
    goals: ["cardio", "metabolic"],
  };

  const recs = vitalisRecommendationSelector({
    age: 2026 - (profile.yearOfBirth || 1978),
    sex: profile.sex || "OTHER",
    diagnosedConditions: profile.diagnosedConditions || [],
    medications: profile.medications || [],
    dietPreference: profile.dietPreference as any,
    clinicianRestrictedExertion: profile.clinicianRestrictedExertion || false,
    primaryGoals: profile.goals || [],
  });

  return c.json({ data: recs });
});

// ----------------------------------------------------
// 8. Preventive Care Timeline
// ----------------------------------------------------
vitalisRouter.get("/preventive-care", async (c) => {
  const patientId = getPatientId(c);
  const profile = store.profiles.get(patientId);
  const age = profile ? 2026 - profile.yearOfBirth : 48;

  const items = vitalisPreventiveEligibility({
    age,
    sex: (profile?.sex as any) || "MALE",
    diagnosedConditions: profile?.diagnosedConditions || ["Pre-diabetes"],
    familyHistory: ["diabetes"],
    lastCompletedDates: {
      "PREV-BLOOD-PRESSURE": "2026-04-10",
      "PREV-DIABETES-HBA1C": "2025-08-15",
    },
  });

  return c.json({ data: items });
});

// ----------------------------------------------------
// 9. Behavior What-If Simulator
// ----------------------------------------------------
vitalisRouter.post("/scenarios/simulate", async (c) => {
  const body = await parseVitalisBody(
    c,
    z.object({
      currentDailySteps: z.number().min(0).max(100000).optional(),
      currentWeeklyStrengthSessions: z.number().min(0).max(50).optional(),
      currentSleepHours: z.number().min(0).max(24).optional(),
      simulatedExtraWalkMinutes: z.number().min(0).max(600).optional(),
      simulatedExtraStrengthSessions: z.number().min(0).max(50).optional(),
      simulatedEarlierBedtimeMinutes: z.number().min(0).max(300).optional(),
      sleepHours: z.number().min(0).max(24).optional(),
    }),
  );
  const sim = vitalisBehaviorSimulator({
    currentDailySteps: body.currentDailySteps || 3500,
    currentWeeklyStrengthSessions: body.currentWeeklyStrengthSessions || 0,
    currentSleepHours: body.currentSleepHours || 6.2,
    simulatedExtraWalkMinutes: body.simulatedExtraWalkMinutes || 30,
    simulatedExtraStrengthSessions: body.simulatedExtraStrengthSessions || 2,
    simulatedEarlierBedtimeMinutes: body.simulatedEarlierBedtimeMinutes || 30,
  });
  return c.json({ data: sim });
});

// ----------------------------------------------------
// 10. Evidence-Grounded AI Copilot
// ----------------------------------------------------
vitalisRouter.post("/copilot/chat", async (c) => {
  const patientId = getPatientId(c);
  const body = await parseVitalisBody(
    c,
    z.object({ message: z.string().trim().min(1).max(2000) }),
  );
  const userMsg = body.message.toLowerCase();

  let reply = "I can explain your biomarker trends, summarize exercise targets, or review Indian nutrition ideas based on clinical guidelines.";
  const citations = ["AHA Life's Essential 8 (2022)", "WHO Guidelines on Physical Activity and Sedentary Behaviour (2020)"];

  if (userMsg.includes("hba1c") || userMsg.includes("sugar") || userMsg.includes("glucose")) {
    reply = "Your latest recorded HbA1c is 6.1% (August 2026), indicating a pre-diabetes range. This reflects a three-month average glucose concentration. Guidelines recommend dietary fiber, daily brisk walking, and periodic re-testing every 6 to 12 months in consultation with your doctor.";
    citations.push("ICMR-INDIAB Clinical Guidance for Type 2 Diabetes");
  } else if (userMsg.includes("walk") || userMsg.includes("exercise") || userMsg.includes("step")) {
    reply = "Your current activity plan recommends 150 minutes of moderate aerobic activity weekly (such as 30 minutes of brisk walking 5 days a week) alongside 2 bodyweight strength sessions. Avoid sudden unaccustomed vigorous exertion.";
  }

  audit(patientId, "COPILOT_QUERY", { query: body.message });

  return c.json({
    data: {
      reply,
      citations,
      disclaimer: "Informational summary grounded in medical guidelines. Not an individual diagnosis or prescription.",
    },
  });
});

// ----------------------------------------------------
// 11. Doctor-Ready Longitudinal Summary & Export
// ----------------------------------------------------
vitalisRouter.get("/doctor-summary", async (c) => {
  const patientId = getPatientId(c);
  const profile = store.profiles.get(patientId);
  const age = profile ? 2026 - profile.yearOfBirth : 48;

  const summary: VitalisDoctorSummary = {
    id: "sum_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12),
    patientId,
    generatedAt: new Date().toISOString(),
    patientSummary: {
      age,
      sex: profile?.sex || "MALE",
      bmi: profile?.heightCm && profile?.weightKg ? Number((profile.weightKg / Math.pow(profile.heightCm / 100, 2)).toFixed(1)) : 26.4,
      knownConditions: profile?.diagnosedConditions || ["Pre-diabetes"],
      currentMedications: profile?.medications || ["Metformin 500mg"],
    },
    safetyFlags: [],
    biomarkerTrends: [
      { metric: "HbA1c", baseline: "5.7%", latest: "6.1%", delta: "+0.4%", status: "PRE_DIABETES_RANGE" },
      { metric: "Blood Pressure", baseline: "128/82 mmHg", latest: "126/80 mmHg", delta: "-2 mmHg", status: "STAGE_1_SYS_ELEVATED" },
    ],
    wearableBaseline: {
      meanRestingHr: 62,
      meanHrvRmssd: 48,
      dailyStepsAverage: 6800,
      sleepAverageHours: 7.1,
    },
    preventiveStatus: [
      { item: "HbA1c Screening", status: "DUE_FOR_REVIEW" },
      { item: "Blood Pressure Check", status: "COMPLETED" },
    ],
    algorithmVersions: {
      safetyGate: "V0-SAFETY-2026.1",
      healthspanIndex: "V1-HPI-2026.1",
      ranker: "V2-RANKER-2026.1",
    },
    shareToken: "vit_share_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16),
    isClinicianConfirmed: false,
    disclaimer: "Patient-authorized longitudinal telemetry & clinical records summary. Not machine-diagnosed.",
  };

  store.summaries.set(summary.id, summary);
  audit(patientId, "DOCTOR_SUMMARY_VIEWED", { id: summary.id });

  return c.json({ data: summary });
});

vitalisRouter.post("/doctor-summary/export", async (c) => {
  const patientId = getPatientId(c);
  const body = await parseVitalisBody(
    c,
    z.object({ format: z.enum(["pdf", "json"]).optional() }),
    true,
  );
  audit(patientId, "DOCTOR_SUMMARY_EXPORTED", { format: body.format || "pdf" });
  return c.json({
    data: {
      exportUrl: `https://jeevika.health/api/v1/vitalis/exports/${patientId}_summary.pdf`,
      downloadExpiresInMinutes: 30,
      message: "Clinician summary generated successfully.",
    },
  });
});

// ----------------------------------------------------
// 12. Consents Management
// ----------------------------------------------------
vitalisRouter.get("/consents", async (c) => {
  const patientId = getPatientId(c);
  let consent = store.consents.get(patientId);
  if (!consent) {
    consent = {
      patientId,
      vitalisHealthData: true,
      wearableSync: true,
      clinicianSharing: false,
      researchAnonymized: false,
      herMenstrualSharing: false, // Explicit opt-in required
      grantedAt: new Date().toISOString(),
    };
    store.consents.set(patientId, consent);
  }
  return c.json({ data: consent });
});

vitalisRouter.post("/consents", async (c) => {
  const patientId = getPatientId(c);
  const rawBody = await parseVitalisBody(
    c,
    z.object({
      patientId: z.string().optional(),
      vitalisHealthData: z.boolean().optional(),
      wearableSync: z.boolean().optional(),
      clinicianSharing: z.boolean().optional(),
      researchAnonymized: z.boolean().optional(),
      herMenstrualSharing: z.boolean().optional(),
    }),
  );
  const { patientId: _ignored, ...body } = rawBody;
  const existing = store.consents.get(patientId) || {
    patientId,
    vitalisHealthData: true,
    wearableSync: true,
    clinicianSharing: false,
    researchAnonymized: false,
    herMenstrualSharing: false,
  };
  const updated: VitalisConsent = {
    ...existing,
    ...body,
    patientId,
    grantedAt: new Date().toISOString(),
  };
  store.consents.set(patientId, updated);
  audit(patientId, "CONSENT_UPDATED", body);
  return c.json({ data: updated });
});
