-- Verify that consent and report subjects match the encounter, including legacy references.
CREATE TRIGGER consent_encounter_subject_insert
BEFORE INSERT ON consents
WHEN NOT EXISTS (
  SELECT 1 FROM encounters e
  WHERE e.org_id=NEW.org_id AND e.id=NEW.encounter_id AND e.patient_id=NEW.patient_id
)
BEGIN
  SELECT RAISE(ABORT, 'Consent subject must match encounter');
END;

CREATE TRIGGER consent_encounter_subject_update
BEFORE UPDATE OF org_id,encounter_id,patient_id ON consents
WHEN NOT EXISTS (
  SELECT 1 FROM encounters e
  WHERE e.org_id=NEW.org_id AND e.id=NEW.encounter_id AND e.patient_id=NEW.patient_id
)
BEGIN
  SELECT RAISE(ABORT, 'Consent subject must match encounter');
END;

CREATE TRIGGER cbc_encounter_subject_insert
BEFORE INSERT ON cbc_reports
WHEN NOT EXISTS (
  SELECT 1 FROM encounters e
  WHERE e.org_id=NEW.org_id AND e.id=NEW.encounter_id
    AND e.patient_id=NEW.patient_id AND e.clinic_id=NEW.clinic_id
)
BEGIN
  SELECT RAISE(ABORT, 'CBC subject and clinic must match encounter');
END;

CREATE TRIGGER cbc_encounter_subject_update
BEFORE UPDATE OF org_id,encounter_id,patient_id,clinic_id ON cbc_reports
WHEN NOT EXISTS (
  SELECT 1 FROM encounters e
  WHERE e.org_id=NEW.org_id AND e.id=NEW.encounter_id
    AND e.patient_id=NEW.patient_id AND e.clinic_id=NEW.clinic_id
)
BEGIN
  SELECT RAISE(ABORT, 'CBC subject and clinic must match encounter');
END;

CREATE UNIQUE INDEX emergency_encounter_scope ON encounters(org_id, clinic_id, id);

CREATE TABLE emergency_access_grants (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  clinic_id TEXT NOT NULL,
  encounter_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('urgent-assessment','immediate-handoff')),
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL CHECK(expires_at > issued_at),
  access_count INTEGER NOT NULL DEFAULT 0 CHECK(access_count >= 0),
  last_access_at TEXT,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, clinic_id, encounter_id) REFERENCES encounters(org_id, clinic_id, id),
  FOREIGN KEY (org_id, actor_id) REFERENCES users(org_id, id)
);

CREATE INDEX emergency_access_lease
ON emergency_access_grants(org_id, clinic_id, encounter_id, actor_id, expires_at);

-- A reactivated account must authenticate again, including sessions already suspended at upgrade.
DELETE FROM patient_sessions
WHERE EXISTS (
  SELECT 1 FROM patient_credentials a
  WHERE a.org_id=patient_sessions.org_id AND a.patient_id=patient_sessions.patient_id
    AND a.status<>'ACTIVE'
);

CREATE TRIGGER revoke_suspended_patient_sessions
AFTER UPDATE OF status ON patient_credentials
WHEN NEW.status<>'ACTIVE'
BEGIN
  DELETE FROM patient_sessions WHERE org_id=NEW.org_id AND patient_id=NEW.patient_id;
END;

CREATE TRIGGER kiosk_encounter_clinic_insert
BEFORE INSERT ON kiosk_intakes
WHEN NOT EXISTS (
  SELECT 1 FROM encounters e
  WHERE e.org_id=NEW.org_id AND e.id=NEW.encounter_id AND e.clinic_id=NEW.clinic_id
)
BEGIN
  SELECT RAISE(ABORT, 'Kiosk intake clinic must match encounter');
END;

CREATE TRIGGER kiosk_encounter_clinic_update
BEFORE UPDATE OF org_id,encounter_id,clinic_id ON kiosk_intakes
WHEN NOT EXISTS (
  SELECT 1 FROM encounters e
  WHERE e.org_id=NEW.org_id AND e.id=NEW.encounter_id AND e.clinic_id=NEW.clinic_id
)
BEGIN
  SELECT RAISE(ABORT, 'Kiosk intake clinic must match encounter');
END;

CREATE TRIGGER encounter_subject_immutable
BEFORE UPDATE OF org_id,id,patient_id,clinic_id ON encounters
WHEN OLD.org_id<>NEW.org_id OR OLD.id<>NEW.id OR OLD.patient_id<>NEW.patient_id OR OLD.clinic_id<>NEW.clinic_id
BEGIN
  SELECT RAISE(ABORT, 'Encounter identity, patient and clinic are immutable');
END;
