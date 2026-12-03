-- Existing sessions cannot inherit a changed clinic, credential, or privilege.
ALTER TABLE emergency_access_grants ADD COLUMN revoked_at TEXT;

CREATE TRIGGER staff_session_revoke_account_update
AFTER UPDATE OF role,clinic_id,password_hash,password_salt ON users
WHEN NEW.role<>OLD.role OR NEW.clinic_id<>OLD.clinic_id
  OR NEW.password_hash<>OLD.password_hash OR NEW.password_salt<>OLD.password_salt
BEGIN
  DELETE FROM sessions WHERE org_id=OLD.org_id AND user_id=OLD.id;
  UPDATE emergency_access_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE org_id=OLD.org_id AND actor_id=OLD.id AND revoked_at IS NULL;
END;

CREATE TRIGGER staff_session_revoke_clinic_grant_insert
AFTER INSERT ON staff_clinic_roles
BEGIN
  DELETE FROM sessions WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
  UPDATE emergency_access_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE org_id=NEW.org_id AND actor_id=NEW.user_id AND revoked_at IS NULL;
END;

CREATE TRIGGER staff_session_revoke_clinic_grant_update
AFTER UPDATE ON staff_clinic_roles
WHEN NEW.org_id<>OLD.org_id OR NEW.clinic_id<>OLD.clinic_id
  OR NEW.user_id<>OLD.user_id OR NEW.role<>OLD.role
BEGIN
  DELETE FROM sessions WHERE (org_id=OLD.org_id AND user_id=OLD.user_id)
    OR (org_id=NEW.org_id AND user_id=NEW.user_id);
  UPDATE emergency_access_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE revoked_at IS NULL AND ((org_id=OLD.org_id AND actor_id=OLD.user_id)
    OR (org_id=NEW.org_id AND actor_id=NEW.user_id));
END;

CREATE TRIGGER staff_session_revoke_clinic_grant_delete
AFTER DELETE ON staff_clinic_roles
BEGIN
  DELETE FROM sessions WHERE org_id=OLD.org_id AND user_id=OLD.user_id;
  UPDATE emergency_access_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE org_id=OLD.org_id AND actor_id=OLD.user_id AND revoked_at IS NULL;
END;

CREATE TRIGGER patient_session_revoke_credential_update
AFTER UPDATE OF password_hash,password_salt ON patient_credentials
WHEN NEW.password_hash<>OLD.password_hash OR NEW.password_salt<>OLD.password_salt
BEGIN
  DELETE FROM patient_sessions WHERE org_id=OLD.org_id AND patient_id=OLD.patient_id;
END;
