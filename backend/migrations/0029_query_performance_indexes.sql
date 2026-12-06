CREATE INDEX IF NOT EXISTS encounters_queue_status_created
  ON encounters(org_id, clinic_id, status, created_at DESC, id);

CREATE INDEX IF NOT EXISTS encounters_queue_created
  ON encounters(org_id, clinic_id, created_at DESC, id);

CREATE INDEX IF NOT EXISTS consents_care_active
  ON consents(org_id, encounter_id)
  WHERE purpose = 'care' AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS inventory_batches_clinic_expiry
  ON inventory_batches(org_id, clinic_id, expiry, id);

CREATE INDEX IF NOT EXISTS sales_org_status_clinic_created
  ON sales(org_id, status, clinic_id, created_at DESC, id);

CREATE INDEX IF NOT EXISTS command_expenses_active_date
  ON command_expenses(org_id, expense_date, clinic_id)
  WHERE voided_at IS NULL;
