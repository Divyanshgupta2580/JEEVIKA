import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { matchedRoutes } from "hono/route";
import { dataSocketPath } from "./data-socket";
import type { IntegrationContext } from "./context";
import { clinicalAccessEnabled } from "./modules/cbc/routes";
import { getStaffPrincipal } from "./staff-access";
import { patientCookieRequested, patientCredential } from "./patient-cookie";
import { validatePatientSession } from "./patient-session";
import { sessionOrgId } from "./security";
import { isCrossSiteFetch } from "./staff-cookie";
import { clinicalOriginAllowed } from "./staff-session";

type Access = "public" | "fixture" | "unavailable" | "demo" | "staff" | "patient" | "record";

const publicRoutes = new Set([
  "GET /capabilities",
  "GET /auth/clinical",
  "GET /cbc/capabilities",
  "GET /auth/password-reset/capabilities",
  "POST /auth/password-reset/request",
  "POST /auth/password-reset/confirm",
  "POST /auth/login",
  "POST /auth/mfa/verify",
  "GET /auth/webauthn/capabilities",
  "POST /auth/webauthn/authenticate/options",
  "POST /auth/webauthn/authenticate/verify",
  "POST /auth/patient/signup",
  "POST /auth/patient/login",
  "POST /auth/patient/logout",
  "GET /auth/patient/otp/capabilities",
  "POST /auth/patient/otp/start",
  "POST /auth/patient/otp/verify",
  "GET /kiosk/capabilities",
  "GET /kiosk/speech/:locale/:prompt",
  "POST /kiosk/intake",
  "POST /billing/webhook/razorpay", // Verifies the provider signature against the configured sandbox tenant.
  `GET ${dataSocketPath.slice("/api/v1".length)}`, // Credential is supplied in the WebSocket subprotocol.
  "POST /demo/session",
  "POST /abdm/abha/verify",
  "POST /insurance/coverage-eligibility/check",
  "POST /documents/ocr",
  "POST /intake/session",
  "POST /intake/sentinel",
  "POST /intake/consent",
  "POST /intake/stt",
  "POST /intake/translate",
  "POST /intake/soap",
  "POST /intake/chat",
  "POST /algorithms/:name",
  "POST /ops/savings-meter",
  "POST /bridge/rx2shelf/plan",
  "POST /bridge/rx2shelf",
  "GET /bridge/threadpulse/hazard",
  "POST /bridge/threadpulse",
  "POST /home/vitals",
  "POST /home/drift",
]);
const demoSessionRoutes = new Set([
  "POST /consent", "GET /record", "GET /record/fhir", "POST /lang/welcome",
  "GET /summary", "POST /observations", "GET /demo/scenario", "GET /privacy",
  "GET /audit/verify", "DELETE /record",
]);
const unavailable = new Set([
  "GET /home/nurse/queue", "POST /home/whatsapp/webhook", "POST /platform/auth/login",
]);
const staffRoutes = new Set([
  "POST /auth/logout",
  "GET /auth/mfa/status",
  "POST /auth/mfa/totp/enroll",
  "POST /auth/mfa/totp/confirm",
  "POST /auth/mfa/disable",
  "POST /auth/step-up",
  "GET /auth/webauthn/credentials",
  "POST /auth/webauthn/register/options",
  "POST /auth/webauthn/register/verify",
  "POST /auth/webauthn/stepup/options",
  "POST /auth/webauthn/stepup/verify",
  "POST /auth/webauthn/credentials/:id/revoke",
  "GET /auth/sessions",
  "POST /auth/sessions/:id/revoke",
  "POST /auth/sessions/revoke-others",
  "POST /auth/sessions/revoke-all",
  "POST /auth/sessions/rotate",
  "GET /auth/me",
  "GET /ayush/cases/:id",
  "PUT /ayush/cases/:id",
  "GET /billing",
  "POST /billing/checkouts",
  "POST /billing/checkouts/:id/dismiss",
  "POST /billing/checkouts/:id/reconcile",
  "POST /billing/checkouts/:id/resume",
  "POST /billing/checkouts/:id/verify",
  "GET /billing/history/export",
  "POST /billing/subscription/cancel",
  "GET /cbc/reports",
  "POST /cbc/reports",
  "DELETE /cbc/reports/:id",
  "GET /cbc/reports/:id",
  "POST /cbc/reports/:id/confirm",
  "GET /cbc/reports/:id/document",
  "PUT /cbc/reports/:id/document",
  "POST /cbc/reports/:id/predict",
  "POST /clinical/casualty/admissions",
  "POST /clinical/casualty/admissions/:id/discharge",
  "GET /clinical/casualty/board",
  "POST /clinical/casualty/encounters/:id/emergency-access",
  "GET /clinical/casualty/encounters/:id/emergency-access/:grant",
  "POST /clinical/casualty/locations",
  "POST /clinical/casualty/locations/:id/ready",
  "POST /clinical/casualty/referrals",
  "POST /clinical/casualty/referrals/:id/acknowledge",
  "GET /clinical/command/audit",
  "GET /clinical/command/clinics",
  "GET /clinical/command/equipment",
  "POST /clinical/command/equipment",
  "DELETE /clinical/command/equipment/:id",
  "GET /clinical/command/expenses",
  "POST /clinical/command/expenses",
  "DELETE /clinical/command/expenses/:id",
  "POST /clinical/command/expenses/:id/occurrences",
  "POST /clinical/command/hq/branches",
  "GET /clinical/command/hq/branches/:id",
  "GET /clinical/command/hq/branches/:id/duty",
  "PATCH /clinical/command/hq/branches/:id/status",
  "GET /clinical/command/hq/finance",
  "GET /clinical/command/hq/finance/branches/:clinic/receipts/:id",
  "GET /clinical/command/hq/fleet",
  "POST /clinical/command/hq/organization",
  "GET /clinical/command/hq/stock",
  "GET /clinical/command/hq/transfers",
  "POST /clinical/command/hq/transfers",
  "POST /clinical/command/hq/transfers/batch",
  "GET /clinical/command/notifications",
  "POST /clinical/command/notifications/read",
  "GET /clinical/command/roster/:clinic",
  "POST /clinical/command/roster/:clinic/shifts",
  "DELETE /clinical/command/roster/:clinic/shifts/:id",
  "PUT /clinical/command/roster/:clinic/shifts/:id",
  "POST /clinical/command/roster/:clinic/staff/:id/check-in",
  "POST /clinical/command/roster/:clinic/staff/:id/check-out",
  "PUT /clinical/command/roster/:clinic/staff/:id/shift",
  "POST /clinical/ipd/admissions",
  "POST /clinical/ipd/admissions/:id/billing",
  "POST /clinical/ipd/admissions/:id/discharge",
  "POST /clinical/ipd/admissions/:id/transfer",
  "POST /clinical/ipd/beds/:bedId/distress",
  "GET /clinical/ipd/billing",
  "GET /clinical/ipd/board",
  "POST /clinical/ipd/distress/:id/acknowledge",
  "POST /clinical/ipd/distress/:id/resolve",
  "GET /clinical/ipd/distress/active",
  "POST /clinical/ipd/locations",
  "POST /clinical/ipd/locations/:id/maintenance",
  "POST /clinical/ipd/locations/:id/ready",
  "GET /clinical/ledger",
  "POST /clinical/ledger/lock",
  "GET /clinical/nurse-calls",
  "POST /clinical/nurse-calls/outcomes",
  "POST /clinical/nurse-calls/tasks/:id/acknowledge",
  "GET /clinical/pharmacy/catalog",
  "POST /clinical/pharmacy/catalog",
  "GET /clinical/pharmacy/catalog/substitution-evidence",
  "POST /clinical/pharmacy/catalog/substitution-evidence",
  "POST /clinical/pharmacy/catalog/substitution-evidence/:id/revoke",
  "GET /clinical/pharmacy/generic-candidates",
  "POST /clinical/pharmacy/checkout",
  "GET /clinical/pharmacy/inflow",
  "GET /clinical/pharmacy/inflow/:id/quote",
  "GET /clinical/pharmacy/inventory",
  "GET /clinical/pharmacy/inventory/batches/:id/writeoffs",
  "POST /clinical/pharmacy/inventory/batches/:id/writeoffs",
  "POST /clinical/pharmacy/prescriptions",
  "GET /clinical/pharmacy/prescriptions/draft/:id",
  "PUT /clinical/pharmacy/prescriptions/draft/:id",
  "GET /clinical/pharmacy/prescriptions/encounter/:id",
  "POST /clinical/pharmacy/prescriptions/quote",
  "GET /clinical/pharmacy/receipts/:id",
  "GET /clinical/procurement/grn",
  "POST /clinical/procurement/grn",
  "GET /clinical/procurement/orders",
  "POST /clinical/procurement/orders",
  "POST /clinical/procurement/orders/:id/issue",
  "GET /clinical/procurement/suppliers",
  "POST /clinical/procurement/suppliers",
  "PUT /clinical/procurement/suppliers/:id/status",
  "GET /clinical/recovery/:encounter",
  "POST /clinical/recovery/:encounter",
  "GET /clinical/refills",
  "POST /clinical/refills/:id/hold",
  "POST /clinical/refills/:id/release",
  "GET /clinical/refills/approval/:encounter",
  "POST /clinical/refills/approval/:line",
  "GET /clinical/wellness/:encounter",
  "GET /encounters",
  "POST /encounters",
  "GET /encounters/:id",
  "POST /encounters/:id/review",
  "POST /encounters/:id/revoke",
  "POST /encounters/:id/revoke/:purpose",
  "GET /intake/:id",
  "PATCH /intake/:id",
  "POST /intake/:id/status",
  "POST /intake/encounter",
  "GET /intake/encounter/:id",
  "PATCH /intake/encounter/:id",
  "POST /intake/encounter/:id/status",
  "GET /intake/queue",
  "POST /maritime/agents/:agentId/run",
  "POST /maritime/mesh/audit-all",
  "GET /maritime/status",
  "GET /maritime/telemetry",
  "GET /platform/audit/verify",
  "DELETE /prune/cache",
  "GET /prune/cache",
  "POST /prune/firewall/simulate-injection",
  "POST /prune/gateway/chat",
  "POST /prune/gateway/check",
  "POST /prune/gateway/translate-copy",
  "POST /prune/clinical/translate-symptoms",
  "POST /prune/clinical/translate-note",
  "POST /prune/clinical/review-translation",
  "POST /prune/clinical/draft-soap",
  "POST /prune/clinical/explain-recovery",
  "POST /prune/clinical/fallback-recovery",
  "POST /prune/clinical/publish-recovery",
  "POST /prune/clinical/explain-medicine",
  "POST /prune/clinical/explain-rejection",
  "POST /prune/clinical/suggest-search",
  "POST /prune/redaction/preview",
  "GET /prune/status",
  "GET /prune/telemetry",
  "GET /prune/waf",
]);
const patientRoutes = new Set([
  "GET /auth/patient/me",
  "GET /auth/patient/sessions",
  "POST /auth/patient/sessions/rotate",
  "POST /auth/patient/sessions/revoke-others",
  "POST /auth/patient/sessions/revoke-all",
  "POST /auth/patient/sessions/:id/revoke",
  "POST /home/companion/check-in",
  "GET /home/companion/drift",
  "GET /home/companion/recovery-plan",
  "GET /home/companion/recovery-explanations",
  "GET /home/companion/her",
  "POST /home/companion/her",
  "POST /home/companion/her/consent",
  "GET /home/companion/prakriti",
  "GET /home/companion/prescriptions",
  "POST /home/companion/refills",
  "POST /home/companion/refills/:id/cancel",
  "GET /home/companion/thread",
  "GET /home/companion/vitalis",
  "POST /home/companion/vitalis",
  "POST /home/companion/vitalis/consent",
  "GET /home/companion/wellness/shares",
  "POST /home/companion/wellness/shares",
  "POST /home/companion/wellness/shares/:id/revoke",
  "POST /home/companion/yoga",
  "GET /patient/:id/ayurveda",
  "PUT /patient/:id/ayurveda",
  "GET /patient/:id/preferences",
  "PUT /patient/:id/preferences",
  "GET /patient/:id/profile",
  "PUT /patient/:id/profile",
]);
const recordRoutes = new Set([
  "GET /patients",
  "POST /patients",
  "GET /patients/:id",
  "PUT /patients/:id",
  "GET /prescriptions",
  "POST /prescriptions",
  "GET /prescriptions/:id",
  "PUT /prescriptions/:id/adherence",
  "GET /prescriptions/patient/:id",
]);
const fixtureRoutes = new Set([
  "GET /her/consent",
  "POST /her/consent",
  "GET /her/cycles",
  "POST /her/cycles",
  "POST /her/demo/seed",
  "POST /her/doctor-summary",
  "POST /her/doctor-summary/:id/revoke",
  "GET /her/doctor-summary/:token",
  "GET /her/pcod-assessment",
  "GET /her/phases/calendar",
  "GET /her/phases/today",
  "GET /her/profile",
  "POST /her/profile",
  "GET /her/questionnaires/:code",
  "POST /her/questionnaires/:code",
  "POST /her/screening/evaluate",
  "GET /her/symptoms",
  "POST /her/symptoms",
  "GET /her/trends",
  "POST /her/wearables/sync",
  "GET /her/wellness",
  "POST /ipd/beds/:bedId/distress",
  "POST /ipd/distress/:id/acknowledge",
  "GET /ipd/distress/active",
  "GET /ops/inventory/radar",
  "GET /ops/ledger/summary",
  "POST /ops/pos/sale",
  "POST /vitalis/assessments",
  "PATCH /vitalis/assessments/:id/answers",
  "POST /vitalis/assessments/:id/complete",
  "GET /vitalis/biomarkers/trends",
  "GET /vitalis/consents",
  "POST /vitalis/consents",
  "POST /vitalis/copilot/chat",
  "GET /vitalis/doctor-summary",
  "POST /vitalis/doctor-summary/export",
  "GET /vitalis/fitness/cardio",
  "GET /vitalis/healthspan-index",
  "POST /vitalis/observations",
  "GET /vitalis/overview",
  "GET /vitalis/plans/exercise",
  "GET /vitalis/plans/nutrition",
  "GET /vitalis/preventive-care",
  "GET /vitalis/profile",
  "PUT /vitalis/profile",
  "GET /vitalis/questionnaire",
  "GET /vitalis/readiness",
  "GET /vitalis/recommendations",
  "POST /vitalis/scenarios/simulate",
  "GET /vitalis/wearables/connections",
  "POST /vitalis/wearables/sync",
]);

export function routeAccess(method: string, registeredPath: string): Access | null {
  if (!registeredPath.startsWith("/api/v1/")) return null;
  const key = method + " " + registeredPath.slice("/api/v1".length);
  if (publicRoutes.has(key)) return "public";
  if (demoSessionRoutes.has(key)) return "demo";
  if (fixtureRoutes.has(key)) return "fixture";
  if (unavailable.has(key)) return "unavailable";
  if (patientRoutes.has(key)) return "patient";
  if (recordRoutes.has(key)) return "record";
  if (staffRoutes.has(key)) return "staff";
  return null;
}

// This is the credential boundary. Route handlers still enforce function and object access.
export const apiAccess: MiddlewareHandler<IntegrationContext> = async (c, next) => {
  if (c.req.method === "OPTIONS") return next();
  const route = matchedRoutes(c).find(
    ({ path, method }) => method === c.req.method && path.startsWith("/api/v1/"),
  );
  if (!route) return c.json({ error: "API route unavailable" }, 404);
  const access = routeAccess(route.method, route.path);
  if (!access) return c.json({ error: "API route unavailable" }, 404);
  if (access === "unavailable") return c.json({ error: "Integration unavailable" }, 503);
  if (access === "public" || access === "fixture" || access === "demo") return next();

  // Preserve the explicit disabled-workspace response before asking for credentials.
  if (route.path.startsWith("/api/v1/cbc/") && c.env && !clinicalAccessEnabled(c.env))
    return c.json({ error: "CBC clinical workspace is not enabled" }, 503);

  c.header("Cache-Control", "private, no-store");
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && isCrossSiteFetch(c.req.raw)) {
    throw new HTTPException(403, { message: "Cross-origin write rejected" });
  }
  const auth = c.req.header("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (access === "patient" || (access === "record" && (sessionOrgId(token, "patient") || patientCookieRequested(c)))) {
    const patientToken = patientCredential(c);
    const session = patientToken && await validatePatientSession(c.env, patientToken);
    if (!session) throw new HTTPException(401, { message: "Patient session required" });
    c.set("patientSession", session);
  } else {
    const principal = await getStaffPrincipal(c);
    if (!principal) throw new HTTPException(401, { message: "Staff session required" });
    c.set("principal", principal);
  }
  if (
    c.req.method !== "GET" &&
    c.req.method !== "HEAD" &&
    (isCrossSiteFetch(c.req.raw) || !clinicalOriginAllowed(c.req.raw, c.env))
  ) {
    throw new HTTPException(403, { message: "Cross-origin write rejected" });
  }
  return next();
};
