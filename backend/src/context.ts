import type { Principal } from "../../packages/shared/integration";
import type { Database } from "./database";
import type { PatientSession } from "./patient-session";

export type StaffSessionAuth = {
  tokenHash: string;
  expiresAt: string;
  amr: string[];
  stepUpUntil: string | null;
  mfaVerified: boolean;
  deviceId: string | null;
  deviceLabel: string | null;
};

export type Env = {
  DB: Database;
  ENVIRONMENT: string;
  DEMO_MODE?: string;
  PATIENT_SIGNUP_ORG?: string;
  PASSWORD_RECOVERY?: { fetch(request: Request): Promise<Response> };
  PUBLIC_ORIGIN?: string;
  STAFF_COOKIE_AUTH?: string;
  PATIENT_COOKIE_AUTH?: string;
  WEBAUTHN_RP_ID?: string;
  WEBAUTHN_RP_NAME?: string;
  ENFORCE_PRIVILEGED_MFA?: string;
  ENFORCE_STEP_UP?: string;
  AUTH_TOTP_ENCRYPTION_KEY?: string;
  AUTH_TOTP_ENCRYPTION_KEY_PREVIOUS?: string;
  PLATFORM_SUPER_ADMINS?: string;
  ORGANIZATION_OWNERS?: string;
  PRUNE_API_KEY?: string;
  PRUNE_APPROVED_CLINICAL_PAYLOAD_SHA256?: string;
  PRUNE_CLINICAL_FIXTURE?: { fetch(request: Request): Promise<Response> };
  PRUNE_SANDBOX_ENABLED?: string;
  PRUNE_COPY_DAILY_LIMIT?: string;
  PRUNE_BASE_URL?: string;
  PRUNE_MODEL?: string;
  ASSETS?: { fetch(request: Request): Promise<Response> };
  BILLING_TEST_ORG?: string;
  RAZORPAY_TEST_KEY_ID?: string;
  RAZORPAY_TEST_KEY_SECRET?: string;
  RAZORPAY_TEST_WEBHOOK_SECRET?: string;
  CBC_DOCUMENTS?: R2Bucket;
  CBC_ENABLED?: string;
  CBC_INFERENCE_ENABLED?: string;
  CBC_MAINTENANCE_ORGS?: string;
  SARVAM_API_KEY?: string;
  SARVAM_SPEECH_ENABLED?: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
};
export type IntegrationContext = {
  Bindings: Env;
  Variables: {
    principal: Principal;
    staffSessionAuth?: StaffSessionAuth;
    patientSession?: PatientSession;
    requestId: string;
    cbcSourceAvailable?: boolean;
  };
};
