export const clinicalMigrationPaths = [
  "backend/migrations/0001_intake.sql",
  "backend/migrations/0002_jeevika_her.sql",
  "backend/migrations/0002_pharmacy.sql",
  "backend/migrations/0003_jeevika_vitalis.sql",
  "backend/migrations/0005_clinic_token_sequences.sql",
  "backend/cbc-migrations/0006_cbc.sql",
  "backend/migrations/0008_phase4.sql",
  "backend/migrations/0009_patient_experience.sql",
  "backend/migrations/0010_clinical_handoffs.sql",
  "backend/migrations/0011_procurement_stock.sql",
  "backend/migrations/0012_authorized_workspaces.sql",
  "backend/migrations/0013_kiosk_speech_cache.sql",
  "backend/migrations/0014_durable_accounts.sql",
  "backend/migrations/0015_kiosk_consent_withdrawals.sql",
  "backend/migrations/0016_clinical_prescription_review.sql",
  "backend/migrations/0017_hq_command_data.sql",
  "backend/migrations/0018_continuity_of_care.sql",
  "backend/migrations/0019_clinical_admin_workflows.sql",
  "backend/migrations/0020_sandbox_billing.sql",
  "backend/migrations/0021_hq_finance_indexes.sql",
  "backend/migrations/0022_history_notifications.sql",
  "backend/migrations/0023_authorization_boundaries.sql",
  "backend/migrations/0024_credential_session_revocation.sql",
  "backend/migrations/0025_verified_medicine_substitutions.sql",
  "backend/migrations/0026_reviewed_recovery_explanations.sql",
  "backend/migrations/0027_auth_security_controls.sql",
  "backend/migrations/0028_tenant_patient_uniqueness.sql",
  "backend/migrations/0029_query_performance_indexes.sql",
] as const;

// The build's target migration. This does not describe an installed database.
export const clinicalSchemaTarget =
  clinicalMigrationPaths.at(-1)?.split("/").at(-1) ?? "";
