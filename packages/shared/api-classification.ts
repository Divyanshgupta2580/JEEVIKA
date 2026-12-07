export type EndpointSurfaceClass =
  | "supported-public-contract"
  | "supported-staff-contract"
  | "supported-patient-contract"
  | "demo-session-contract"
  | "internal-platform"
  | "compatibility-adapter"
  | "fixture-only"
  | "unavailable"
  | "protocol-or-signed-callback";

export type OpenApiDocumentTarget =
  | "integrationOpenapi"
  | "openapi"
  | "excluded-private-or-compat";

export type ClassifiedOperation = {
  operation: string;
  classification: EndpointSurfaceClass;
  documentedIn: OpenApiDocumentTarget;
  reason: string;
};

const exactOverrides: Record<string, Omit<ClassifiedOperation, "operation">> = {
  "GET /api/v1/socket": {
    classification: "protocol-or-signed-callback",
    documentedIn: "excluded-private-or-compat",
    reason:
      "WebSocket subprotocol upgrade (Sec-WebSocket-Protocol: jeevika-data-v1), not a REST JSON endpoint.",
  },
  "POST /api/v1/billing/webhook/razorpay": {
    classification: "protocol-or-signed-callback",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Provider-signed Razorpay HMAC-SHA256 webhook callback verified against configured sandbox credentials.",
  },
  "POST /api/v1/documents/ocr": {
    classification: "unavailable",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Explicitly unavailable (503 OCR_UNAVAILABLE); retired legacy upload extractor.",
  },
  "POST /api/v1/intake/soap": {
    classification: "unavailable",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Explicitly unavailable (503 UNAVAILABLE); directs callers to authenticated clinician documentation workspace.",
  },
  "GET /api/v1/platform/audit/verify": {
    classification: "unavailable",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Explicitly unavailable (501); platform cryptographic verification endpoint not activated.",
  },
  "GET /api/v1/home/nurse/queue": {
    classification: "unavailable",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Explicitly unavailable (410); directs to /api/v1/clinical/nurse-calls.",
  },
  "POST /api/v1/home/whatsapp/webhook": {
    classification: "unavailable",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Explicitly unavailable (503); external messaging channel disabled.",
  },
  "POST /api/v1/platform/auth/login": {
    classification: "unavailable",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Explicitly unavailable (410); directs to verified POST /api/v1/auth/login.",
  },
  "POST /api/v1/abdm/abha/verify": {
    classification: "fixture-only",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Synthetic ABHA verification fixture returning 503 outside development/test/demo environments.",
  },
  "POST /api/v1/insurance/coverage-eligibility/check": {
    classification: "fixture-only",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Synthetic PM-JAY eligibility fixture returning 503 outside development/test/demo environments.",
  },
  "POST /api/v1/intake/stt": {
    classification: "fixture-only",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Synthetic speech stub returning 503 outside development/test/demo environments.",
  },
  "GET /api/v1/demo/scenario": {
    classification: "demo-session-contract",
    documentedIn: "openapi",
    reason: "Legacy synthetic demo session scenario fixture.",
  },
  "POST /api/v1/lang/welcome": {
    classification: "demo-session-contract",
    documentedIn: "openapi",
    reason: "Legacy synthetic demo speech welcome helper.",
  },
  "POST /api/v1/demo/session": {
    classification: "demo-session-contract",
    documentedIn: "openapi",
    reason:
      "Synthetic demo session bootstrap documented in packages/shared/openapi.ts.",
  },
  "GET /api/v1/capabilities": {
    classification: "supported-public-contract",
    documentedIn: "integrationOpenapi",
    reason:
      "Supported runtime capability discovery contract (also present in demo openapi.ts).",
  },
  "GET /api/v1/bridge/threadpulse/hazard": {
    classification: "supported-staff-contract",
    documentedIn: "integrationOpenapi",
    reason:
      "Supported staff-authorized continuity cohort demand endpoint mounted at /bridge/threadpulse/hazard.",
  },
  "POST /api/v1/intake/translate": {
    classification: "supported-public-contract",
    documentedIn: "integrationOpenapi",
    reason:
      "Supported redacted local lexicon wording preview used during kiosk intake.",
  },
  "POST /api/v1/intake/chat": {
    classification: "supported-public-contract",
    documentedIn: "integrationOpenapi",
    reason:
      "Supported multilingual kiosk triage step endpoint using Sentinel red-flag logic.",
  },
  "POST /api/v1/bridge/rx2shelf": {
    classification: "compatibility-adapter",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Legacy compatibility wrapper; canonical contract is POST /api/v1/algorithms/{name}.",
  },
  "POST /api/v1/bridge/rx2shelf/plan": {
    classification: "compatibility-adapter",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Legacy compatibility plan alias; canonical contract is POST /api/v1/algorithms/{name}.",
  },
  "POST /api/v1/bridge/threadpulse": {
    classification: "compatibility-adapter",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Legacy compatibility wrapper; canonical contract is POST /api/v1/algorithms/{name}.",
  },
  "POST /api/v1/ops/savings-meter": {
    classification: "compatibility-adapter",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Legacy stateless compatibility wrapper for savingsMeter algorithm.",
  },
  "POST /api/v1/home/vitals": {
    classification: "compatibility-adapter",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Legacy stateless compatibility alias for driftRadar; authenticated patients use POST /api/v1/home/companion/check-in.",
  },
  "POST /api/v1/home/drift": {
    classification: "compatibility-adapter",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Legacy stateless compatibility alias for driftRadar; canonical algorithm route is POST /api/v1/algorithms/{name}.",
  },
  "POST /api/v1/intake/session": {
    classification: "compatibility-adapter",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Legacy stateless kiosk compatibility alias; supported workflow is POST /api/v1/kiosk/intake.",
  },
  "POST /api/v1/intake/sentinel": {
    classification: "compatibility-adapter",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Legacy stateless compatibility wrapper; canonical route is POST /api/v1/algorithms/{name}.",
  },
  "POST /api/v1/intake/consent": {
    classification: "compatibility-adapter",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Legacy stateless consent receipt shim; durable consent is recorded via POST /api/v1/kiosk/intake.",
  },
};

export function classifyWorkerOperation(
  operation: string,
  accessTier:
    | "public"
    | "fixture"
    | "unavailable"
    | "demo"
    | "staff"
    | "patient"
    | "record",
): ClassifiedOperation {
  const exact = exactOverrides[operation];
  if (exact) return { operation, ...exact };

  const [, path = ""] = operation.split(" ", 2);

  if (accessTier === "unavailable") {
    return {
      operation,
      classification: "unavailable",
      documentedIn: "excluded-private-or-compat",
      reason: "Explicitly disabled in apiAccess middleware (503).",
    };
  }
  if (accessTier === "fixture") {
    return {
      operation,
      classification: "fixture-only",
      documentedIn: "excluded-private-or-compat",
      reason:
        "Standalone synthetic fixture or in-memory shim (returns 410 with DB bound or 503 outside dev/test/demo).",
    };
  }
  if (accessTier === "demo") {
    return {
      operation,
      classification: "demo-session-contract",
      documentedIn: "openapi",
      reason:
        "Legacy ephemeral synthetic-demo session API documented in packages/shared/openapi.ts.",
    };
  }
  if (accessTier === "record") {
    return {
      operation,
      classification: "compatibility-adapter",
      documentedIn: "excluded-private-or-compat",
      reason:
        "Legacy dual-session read compatibility adapter and 410 migration pointers for /patients and /prescriptions.",
    };
  }
  if (
    path.startsWith("/api/v1/intake/") &&
    path !== "/api/v1/intake/translate" &&
    path !== "/api/v1/intake/chat"
  ) {
    return {
      operation,
      classification: "compatibility-adapter",
      documentedIn: "excluded-private-or-compat",
      reason:
        "Historical staff intake compatibility adapter (/intake/queue read or 410 clinical workflow pointers).",
    };
  }
  if (
    path.startsWith("/api/v1/maritime/") ||
    (path.startsWith("/api/v1/prune/") &&
      !path.startsWith("/api/v1/prune/clinical/"))
  ) {
    return {
      operation,
      classification: "internal-platform",
      documentedIn: "excluded-private-or-compat",
      reason:
        "Internal SUPER_ADMIN / HOSPITAL_ADMIN security-gateway, firewall, cache, redaction, or simulation telemetry endpoint.",
    };
  }
  if (accessTier === "patient") {
    return {
      operation,
      classification: "supported-patient-contract",
      documentedIn: "integrationOpenapi",
      reason:
        "Supported patient-authenticated profile, session, or companion API contract.",
    };
  }
  if (accessTier === "staff") {
    return {
      operation,
      classification: "supported-staff-contract",
      documentedIn: "integrationOpenapi",
      reason:
        "Supported staff-authenticated clinical, operational, billing, auth, or clinical-AI API contract.",
    };
  }
  return {
    operation,
    classification: "supported-public-contract",
    documentedIn: "integrationOpenapi",
    reason:
      "Supported public capability, authentication, kiosk, or deterministic algorithm API contract.",
  };
}

export const workerNonApiInterfaces = [
  {
    name: "GET /healthz",
    classification: "supported-public-contract",
    documentedIn: "integrationOpenapi+openapi",
    reason: "Runtime readiness and schema target identity endpoint.",
  },
  {
    name: "GET /openapi.json",
    classification: "supported-public-contract",
    documentedIn: "self-describing",
    reason: "Serves integrationOpenapi OpenAPI 3.1.0 specification JSON.",
  },
  {
    name: "GET /docs",
    classification: "demo-session-contract",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Minimal HTML reference page for synthetic demonstration consumers.",
  },
  {
    name: "GET /*",
    classification: "supported-public-contract",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Cloudflare Static Assets SPA navigation and static asset boundary.",
  },
  {
    name: "ALL /api/v1/ops/pos/*",
    classification: "unavailable",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Explicit 501 placeholder; active dispensing runs under /api/v1/clinical/pharmacy/*.",
  },
  {
    name: "Worker.scheduled (CBC_MAINTENANCE_ORGS)",
    classification: "internal-platform",
    documentedIn: "excluded-private-or-compat",
    reason:
      "Cloudflare Cron Trigger for explicit tenant-scoped CBC retention pruning; private non-HTTP binding.",
  },
  {
    name: "Durable Objects (ClinicInventory, ClinicHub, TriageSession, OrgAudit)",
    classification: "internal-platform",
    documentedIn: "excluded-private-or-compat",
    reason: "Private Cloudflare Durable Object coordination bindings.",
  },
] as const;
