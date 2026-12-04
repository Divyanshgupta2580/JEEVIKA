CREATE TABLE verified_medicine_substitutions (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  original_sku_id TEXT NOT NULL,
  substitute_sku_id TEXT NOT NULL,
  source_reference TEXT NOT NULL CHECK(length(trim(source_reference)) BETWEEN 1 AND 400),
  reviewed_by TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  route TEXT NOT NULL CHECK(length(trim(route)) BETWEEN 1 AND 80),
  release_characteristics TEXT NOT NULL CHECK(length(trim(release_characteristics)) BETWEEN 1 AND 120),
  excipients_json TEXT NOT NULL CHECK(json_valid(excipients_json) AND json_type(excipients_json)='array'),
  revoked_at TEXT,
  PRIMARY KEY(org_id,id),
  FOREIGN KEY(org_id,original_sku_id) REFERENCES sku(org_id,id),
  FOREIGN KEY(org_id,substitute_sku_id) REFERENCES sku(org_id,id),
  FOREIGN KEY(org_id,reviewed_by) REFERENCES users(org_id,id),
  CHECK(original_sku_id<>substitute_sku_id),
  CHECK(revoked_at IS NULL OR revoked_at>=reviewed_at)
);

CREATE UNIQUE INDEX verified_medicine_substitutions_active
  ON verified_medicine_substitutions(org_id,original_sku_id,substitute_sku_id)
  WHERE revoked_at IS NULL;

CREATE TRIGGER verified_substitution_revoke_only BEFORE UPDATE ON verified_medicine_substitutions
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
  OR NEW.org_id IS NOT OLD.org_id OR NEW.id IS NOT OLD.id
  OR NEW.original_sku_id IS NOT OLD.original_sku_id OR NEW.substitute_sku_id IS NOT OLD.substitute_sku_id
  OR NEW.source_reference IS NOT OLD.source_reference OR NEW.reviewed_by IS NOT OLD.reviewed_by
  OR NEW.reviewed_at IS NOT OLD.reviewed_at OR NEW.route IS NOT OLD.route
  OR NEW.release_characteristics IS NOT OLD.release_characteristics
  OR NEW.excipients_json IS NOT OLD.excipients_json
BEGIN
  SELECT RAISE(ABORT,'SUBSTITUTION_EVIDENCE_IMMUTABLE');
END;

CREATE TRIGGER verified_substitution_no_delete BEFORE DELETE ON verified_medicine_substitutions
BEGIN
  SELECT RAISE(ABORT,'SUBSTITUTION_EVIDENCE_IMMUTABLE');
END;

CREATE TRIGGER prescription_substitution_current BEFORE INSERT ON signed_prescriptions
WHEN NEW.clinical_snapshot_json IS NOT NULL
BEGIN
  SELECT RAISE(ABORT,'SUBSTITUTION_EVIDENCE_CHANGED') WHERE EXISTS (
    SELECT 1 FROM json_each(NEW.clinical_snapshot_json,'$.lines') AS line
    WHERE json_extract(line.value,'$.prescribedSku.id')<>json_extract(line.value,'$.finalSku.id')
      AND NOT EXISTS (
        SELECT 1 FROM verified_medicine_substitutions v
        WHERE v.org_id=NEW.org_id AND v.revoked_at IS NULL AND v.reviewed_at<=NEW.signed_at
          AND v.id=json_extract(line.value,'$.substitutionEvidenceId')
          AND v.original_sku_id=json_extract(line.value,'$.prescribedSku.id')
          AND v.substitute_sku_id=json_extract(line.value,'$.finalSku.id')
      )
  );
END;
