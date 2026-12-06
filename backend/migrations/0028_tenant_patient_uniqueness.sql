-- Patient IDs are local to an organization. Rebuild only the leaf tables
-- to replace their implicit global patient_id indexes while keeping FKs enabled.

CREATE TABLE patient_credentials_new (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  phone_hash TEXT NOT NULL,
  email TEXT,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  phone_verified INTEGER NOT NULL DEFAULT 0 CHECK(phone_verified IN (0,1)),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','SUSPENDED','LOCKED')),
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  lockout_until TEXT,
  last_login TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  FOREIGN KEY (org_id, patient_id) REFERENCES patients(org_id, id) ON DELETE CASCADE
);
INSERT INTO patient_credentials_new (
  id, org_id, patient_id, phone_number, phone_hash, email, password_salt,
  password_hash, phone_verified, status, failed_attempts, lockout_until,
  last_login, created_at, updated_at
)
SELECT
  id, org_id, patient_id, phone_number, phone_hash, email, password_salt,
  password_hash, phone_verified, status, failed_attempts, lockout_until,
  last_login, created_at, updated_at
FROM patient_credentials;
DROP TABLE patient_credentials;
ALTER TABLE patient_credentials_new RENAME TO patient_credentials;
CREATE INDEX idx_patient_creds_org_phone ON patient_credentials(org_id, phone_hash);
CREATE INDEX idx_patient_creds_org_email ON patient_credentials(org_id, email);
CREATE UNIQUE INDEX patient_credentials_account ON patient_credentials(org_id, patient_id);
CREATE UNIQUE INDEX patient_credentials_unique_phone ON patient_credentials(org_id, phone_hash);
CREATE UNIQUE INDEX patient_credentials_unique_email ON patient_credentials(org_id, lower(email)) WHERE email IS NOT NULL;
CREATE TRIGGER revoke_suspended_patient_sessions
AFTER UPDATE OF status ON patient_credentials
WHEN NEW.status<>'ACTIVE'
BEGIN
  DELETE FROM patient_sessions WHERE org_id=NEW.org_id AND patient_id=NEW.patient_id;
END;
CREATE TRIGGER patient_session_revoke_credential_update
AFTER UPDATE OF password_hash,password_salt ON patient_credentials
WHEN NEW.password_hash<>OLD.password_hash OR NEW.password_salt<>OLD.password_salt
BEGIN
  DELETE FROM patient_sessions WHERE org_id=OLD.org_id AND patient_id=OLD.patient_id;
END;

CREATE TABLE patient_ayurvedic_profiles_new (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  primary_dosha TEXT NOT NULL,
  secondary_dosha TEXT DEFAULT 'NONE',
  prakriti_summary TEXT NOT NULL,
  vikriti_aggravation TEXT,
  agni_type TEXT NOT NULL DEFAULT 'SAMAGNI',
  koshtha_type TEXT NOT NULL DEFAULT 'MADHYAMA',
  dietary_guidelines_json TEXT NOT NULL DEFAULT '[]',
  yoga_recommendations_json TEXT NOT NULL DEFAULT '[]',
  assessed_by TEXT NOT NULL DEFAULT 'SELF_ASSESSMENT',
  assessed_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  FOREIGN KEY (org_id, patient_id) REFERENCES patients(org_id, id) ON DELETE CASCADE
);
INSERT INTO patient_ayurvedic_profiles_new (
  id, org_id, patient_id, primary_dosha, secondary_dosha, prakriti_summary,
  vikriti_aggravation, agni_type, koshtha_type, dietary_guidelines_json,
  yoga_recommendations_json, assessed_by, assessed_at, updated_at
)
SELECT
  id, org_id, patient_id, primary_dosha, secondary_dosha, prakriti_summary,
  vikriti_aggravation, agni_type, koshtha_type, dietary_guidelines_json,
  yoga_recommendations_json, assessed_by, assessed_at, updated_at
FROM patient_ayurvedic_profiles;
DROP TABLE patient_ayurvedic_profiles;
ALTER TABLE patient_ayurvedic_profiles_new RENAME TO patient_ayurvedic_profiles;
CREATE INDEX idx_ayurvedic_profiles_org_patient ON patient_ayurvedic_profiles(org_id, patient_id);
CREATE UNIQUE INDEX patient_ayurveda_account ON patient_ayurvedic_profiles(org_id, patient_id);

CREATE TABLE patient_app_preferences_new (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  primary_focus TEXT NOT NULL DEFAULT 'longevity',
  primary_modules_json TEXT NOT NULL DEFAULT '["prescriptions","vitalis","her","yoga"]',
  theme_mode TEXT NOT NULL DEFAULT 'light',
  color_accent TEXT NOT NULL DEFAULT 'botanical_teal',
  language TEXT NOT NULL DEFAULT 'hi',
  notifications_enabled INTEGER NOT NULL DEFAULT 1 CHECK(notifications_enabled IN (0,1)),
  medicine_reminders_enabled INTEGER NOT NULL DEFAULT 1 CHECK(medicine_reminders_enabled IN (0,1)),
  cycle_reminders_enabled INTEGER NOT NULL DEFAULT 1 CHECK(cycle_reminders_enabled IN (0,1)),
  vitals_drift_alerts_enabled INTEGER NOT NULL DEFAULT 1 CHECK(vitals_drift_alerts_enabled IN (0,1)),
  biometric_login_enabled INTEGER NOT NULL DEFAULT 0 CHECK(biometric_login_enabled IN (0,1)),
  reminder_morning_time TEXT NOT NULL DEFAULT '08:00',
  reminder_afternoon_time TEXT NOT NULL DEFAULT '13:00',
  reminder_night_time TEXT NOT NULL DEFAULT '20:30',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  FOREIGN KEY (org_id, patient_id) REFERENCES patients(org_id, id) ON DELETE CASCADE
);
INSERT INTO patient_app_preferences_new (
  id, org_id, patient_id, primary_focus, primary_modules_json, theme_mode,
  color_accent, language, notifications_enabled, medicine_reminders_enabled,
  cycle_reminders_enabled, vitals_drift_alerts_enabled, biometric_login_enabled,
  reminder_morning_time, reminder_afternoon_time, reminder_night_time,
  created_at, updated_at
)
SELECT
  id, org_id, patient_id, primary_focus, primary_modules_json, theme_mode,
  color_accent, language, notifications_enabled, medicine_reminders_enabled,
  cycle_reminders_enabled, vitals_drift_alerts_enabled, biometric_login_enabled,
  reminder_morning_time, reminder_afternoon_time, reminder_night_time,
  created_at, updated_at
FROM patient_app_preferences;
DROP TABLE patient_app_preferences;
ALTER TABLE patient_app_preferences_new RENAME TO patient_app_preferences;
CREATE INDEX idx_patient_app_prefs_org_patient ON patient_app_preferences(org_id, patient_id);
CREATE UNIQUE INDEX patient_preferences_account ON patient_app_preferences(org_id, patient_id);

CREATE TABLE her_profiles_new (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  year_of_birth INTEGER NOT NULL,
  menarche_age INTEGER,
  is_pregnant_or_lactating INTEGER DEFAULT 0,
  hormonal_contraception INTEGER DEFAULT 0,
  diet_preference TEXT DEFAULT 'vegetarian',
  allergies_json TEXT DEFAULT '[]',
  lifestyle_goals_json TEXT DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
);
INSERT INTO her_profiles_new (
  id, org_id, patient_id, year_of_birth, menarche_age, is_pregnant_or_lactating,
  hormonal_contraception, diet_preference, allergies_json, lifestyle_goals_json,
  created_at, updated_at
)
SELECT
  id, org_id, patient_id, year_of_birth, menarche_age, is_pregnant_or_lactating,
  hormonal_contraception, diet_preference, allergies_json, lifestyle_goals_json,
  created_at, updated_at
FROM her_profiles;
DROP TABLE her_profiles;
ALTER TABLE her_profiles_new RENAME TO her_profiles;
CREATE UNIQUE INDEX idx_her_profiles_org_patient ON her_profiles(org_id, patient_id);

CREATE TABLE vitalis_profiles_new (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  year_of_birth INTEGER NOT NULL,
  sex TEXT DEFAULT 'OTHER',
  height_cm REAL,
  weight_kg REAL,
  waist_circumference_cm REAL,
  diagnosed_conditions_json TEXT DEFAULT '[]',
  medications_json TEXT DEFAULT '[]',
  allergies_json TEXT DEFAULT '[]',
  diet_preference TEXT DEFAULT 'vegetarian',
  activity_limitations_json TEXT DEFAULT '[]',
  goals_json TEXT DEFAULT '[]',
  smoking_status TEXT DEFAULT 'never',
  alcohol_intake TEXT DEFAULT 'none',
  clinician_restricted_exertion INTEGER DEFAULT 0,
  onboarding_version TEXT DEFAULT '2026.1',
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
);
INSERT INTO vitalis_profiles_new (
  id, org_id, patient_id, year_of_birth, sex, height_cm, weight_kg,
  waist_circumference_cm, diagnosed_conditions_json, medications_json,
  allergies_json, diet_preference, activity_limitations_json, goals_json,
  smoking_status, alcohol_intake, clinician_restricted_exertion,
  onboarding_version, created_at, updated_at
)
SELECT
  id, org_id, patient_id, year_of_birth, sex, height_cm, weight_kg,
  waist_circumference_cm, diagnosed_conditions_json, medications_json,
  allergies_json, diet_preference, activity_limitations_json, goals_json,
  smoking_status, alcohol_intake, clinician_restricted_exertion,
  onboarding_version, created_at, updated_at
FROM vitalis_profiles;
DROP TABLE vitalis_profiles;
ALTER TABLE vitalis_profiles_new RENAME TO vitalis_profiles;
CREATE UNIQUE INDEX idx_vitalis_profiles_patient ON vitalis_profiles(org_id, patient_id);
