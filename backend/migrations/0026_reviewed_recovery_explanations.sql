CREATE TABLE reviewed_recovery_explanations (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  encounter_id TEXT NOT NULL,
  prescription_id TEXT NOT NULL,
  sku_id TEXT NOT NULL,
  language TEXT NOT NULL CHECK(language IN ('en-IN','hi-IN','pa-IN','ta-IN','te-IN')),
  explanation TEXT NOT NULL CHECK(length(trim(explanation)) BETWEEN 1 AND 4000),
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  PRIMARY KEY (org_id,id),
  FOREIGN KEY (org_id,encounter_id) REFERENCES encounters(org_id,id),
  FOREIGN KEY (org_id,prescription_id) REFERENCES signed_prescriptions(org_id,id),
  FOREIGN KEY (org_id,sku_id) REFERENCES sku(org_id,id),
  FOREIGN KEY (org_id,approved_by) REFERENCES users(org_id,id)
);
CREATE INDEX reviewed_recovery_patient_lookup
  ON reviewed_recovery_explanations(org_id,encounter_id,language,sku_id,approved_at DESC);
