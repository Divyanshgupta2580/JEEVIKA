-- AG-05: Privileged staff MFA, WebAuthn credentials, auth challenges, session device/AMR/step-up metadata.
ALTER TABLE sessions ADD COLUMN device_id TEXT;
ALTER TABLE sessions ADD COLUMN device_label TEXT;
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;
ALTER TABLE sessions ADD COLUMN amr_json TEXT NOT NULL DEFAULT '["pwd"]';
ALTER TABLE sessions ADD COLUMN step_up_until TEXT;

CREATE INDEX IF NOT EXISTS sessions_org_user ON sessions(org_id, user_id, expires_at);

ALTER TABLE patient_sessions ADD COLUMN last_seen_at TEXT;

CREATE TABLE IF NOT EXISTS staff_mfa_factors (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  method TEXT NOT NULL CHECK(method IN ('totp')),
  secret_b32 TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0, 1)),
  last_step INTEGER NOT NULL DEFAULT -1,
  recovery_hashes_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  verified_at TEXT,
  PRIMARY KEY (org_id, user_id),
  FOREIGN KEY (org_id, user_id) REFERENCES users(org_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  account_kind TEXT NOT NULL CHECK(account_kind IN ('staff', 'patient')),
  account_id TEXT NOT NULL,
  rp_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  public_key_jwk TEXT NOT NULL,
  cose_alg INTEGER NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  device_label TEXT NOT NULL,
  transports_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  PRIMARY KEY (org_id, id)
);

CREATE INDEX IF NOT EXISTS webauthn_account_lookup
  ON webauthn_credentials(org_id, account_kind, account_id, revoked_at);

CREATE TABLE IF NOT EXISTS auth_challenges (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('mfa_login', 'webauthn_register', 'webauthn_login', 'webauthn_stepup')),
  account_kind TEXT NOT NULL CHECK(account_kind IN ('staff', 'patient')),
  account_id TEXT NOT NULL,
  challenge TEXT NOT NULL,
  rp_id TEXT,
  origin TEXT,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, id)
);

CREATE INDEX IF NOT EXISTS auth_challenges_cleanup
  ON auth_challenges(org_id, account_kind, account_id, expires_at);

CREATE TRIGGER staff_session_revoke_mfa_delete
AFTER DELETE ON staff_mfa_factors
WHEN OLD.verified = 1
BEGIN
  DELETE FROM sessions WHERE org_id = OLD.org_id AND user_id = OLD.user_id;
  UPDATE emergency_access_grants SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE org_id = OLD.org_id AND actor_id = OLD.user_id AND revoked_at IS NULL;
END;
