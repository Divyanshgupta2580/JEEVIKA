CREATE TABLE care_bed_transfers (
  org_id TEXT NOT NULL,
  clinic_id TEXT NOT NULL,
  id TEXT NOT NULL,
  admission_id TEXT NOT NULL,
  from_location_id TEXT NOT NULL,
  to_location_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  transferred_at TEXT NOT NULL,
  PRIMARY KEY(org_id,id),
  CHECK(from_location_id<>to_location_id),
  FOREIGN KEY(org_id,admission_id) REFERENCES care_admissions(org_id,id),
  FOREIGN KEY(org_id,clinic_id,from_location_id) REFERENCES care_locations(org_id,clinic_id,id),
  FOREIGN KEY(org_id,clinic_id,to_location_id) REFERENCES care_locations(org_id,clinic_id,id),
  FOREIGN KEY(org_id,actor_id) REFERENCES users(org_id,id)
);

CREATE TRIGGER transfer_active_bed AFTER INSERT ON care_bed_transfers BEGIN
  UPDATE care_admissions SET location_id=NEW.to_location_id
  WHERE care_admissions.org_id=NEW.org_id AND care_admissions.clinic_id=NEW.clinic_id AND care_admissions.id=NEW.admission_id
    AND care_admissions.location_id=NEW.from_location_id AND care_admissions.discharged_at IS NULL
    AND EXISTS (SELECT 1 FROM care_locations l WHERE l.org_id=care_admissions.org_id AND l.clinic_id=care_admissions.clinic_id
      AND l.id=care_admissions.location_id AND l.kind='bed')
    AND EXISTS (SELECT 1 FROM care_locations l WHERE l.org_id=care_admissions.org_id AND l.clinic_id=care_admissions.clinic_id
      AND l.id=NEW.to_location_id AND l.kind='bed' AND l.state='available')
    AND EXISTS (SELECT 1 FROM consents c WHERE c.org_id=care_admissions.org_id AND c.encounter_id=care_admissions.encounter_id
      AND c.purpose='care' AND c.revoked_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM ipd_distress_events d WHERE d.org_id=care_admissions.org_id AND d.clinic_id=care_admissions.clinic_id
      AND d.admission_id=care_admissions.id AND d.resolved_at IS NULL);
  SELECT RAISE(ABORT,'BED_TRANSFER_UNAVAILABLE') WHERE changes()<>1;
  UPDATE care_locations SET state='cleaning'
  WHERE org_id=NEW.org_id AND clinic_id=NEW.clinic_id AND id=NEW.from_location_id;
END;

CREATE TRIGGER care_bed_transfer_immutable BEFORE UPDATE ON care_bed_transfers BEGIN
  SELECT RAISE(ABORT,'BED_TRANSFER_IMMUTABLE');
END;
CREATE TRIGGER care_bed_transfer_no_delete BEFORE DELETE ON care_bed_transfers BEGIN
  SELECT RAISE(ABORT,'BED_TRANSFER_IMMUTABLE');
END;

CREATE TABLE ward_room_bills (
  org_id TEXT NOT NULL,
  clinic_id TEXT NOT NULL,
  admission_id TEXT NOT NULL,
  journal_id TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK(typeof(amount_paise)='integer' AND amount_paise>0),
  actor_id TEXT NOT NULL,
  billed_at TEXT NOT NULL,
  PRIMARY KEY(org_id,admission_id),
  FOREIGN KEY(org_id,admission_id) REFERENCES care_admissions(org_id,id),
  FOREIGN KEY(org_id,clinic_id) REFERENCES clinics(org_id,id),
  FOREIGN KEY(org_id,actor_id) REFERENCES users(org_id,id),
  FOREIGN KEY(org_id,journal_id) REFERENCES journals(org_id,id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TRIGGER post_ward_room_bill AFTER INSERT ON ward_room_bills BEGIN
  SELECT RAISE(ABORT,'WARD_BILL_UNAVAILABLE') WHERE NOT EXISTS (
    SELECT 1 FROM care_admissions a JOIN care_locations l
      ON l.org_id=a.org_id AND l.clinic_id=a.clinic_id AND l.id=a.location_id AND l.kind='bed'
    WHERE a.org_id=NEW.org_id AND a.clinic_id=NEW.clinic_id AND a.id=NEW.admission_id AND a.discharged_at IS NOT NULL
  );
  INSERT INTO journals(org_id,id,clinic_id,ref_type,ref_id,date,status)
  VALUES(NEW.org_id,NEW.journal_id,NEW.clinic_id,'ward-room-bill',NEW.admission_id,date(NEW.billed_at,'+330 minutes'),'draft');
  INSERT INTO journal_lines(org_id,id,journal_id,account,debit_paise,credit_paise) VALUES
    (NEW.org_id,NEW.journal_id || ':receivable',NEW.journal_id,'accounts_receivable',NEW.amount_paise,0),
    (NEW.org_id,NEW.journal_id || ':ward',NEW.journal_id,'ward_room_revenue',0,NEW.amount_paise);
  UPDATE journals SET status='posted' WHERE org_id=NEW.org_id AND id=NEW.journal_id;
END;

CREATE TRIGGER ward_room_bill_immutable BEFORE UPDATE ON ward_room_bills BEGIN
  SELECT RAISE(ABORT,'WARD_BILL_IMMUTABLE');
END;
CREATE TRIGGER ward_room_bill_no_delete BEFORE DELETE ON ward_room_bills BEGIN
  SELECT RAISE(ABORT,'WARD_BILL_IMMUTABLE');
END;

CREATE TABLE procurement_suppliers (
  org_id TEXT NOT NULL,
  clinic_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE CHECK(length(trim(name)) BETWEEN 1 AND 150),
  approved_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  archived_at TEXT,
  archived_by TEXT,
  PRIMARY KEY(org_id,clinic_id,id),
  UNIQUE(org_id,clinic_id,name),
  FOREIGN KEY(org_id,clinic_id) REFERENCES clinics(org_id,id),
  FOREIGN KEY(org_id,approved_by) REFERENCES users(org_id,id),
  FOREIGN KEY(org_id,archived_by) REFERENCES users(org_id,id)
);
ALTER TABLE procurement_orders ADD COLUMN supplier_id TEXT;
CREATE TRIGGER check_order_supplier BEFORE INSERT ON procurement_orders
BEGIN
  SELECT RAISE(ABORT,'SUPPLIER_UNAVAILABLE') WHERE
    (NEW.supplier_id IS NULL AND EXISTS (
      SELECT 1 FROM procurement_suppliers s WHERE s.org_id=NEW.org_id AND s.clinic_id=NEW.clinic_id
    )) OR (NEW.supplier_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM procurement_suppliers s WHERE s.org_id=NEW.org_id AND s.clinic_id=NEW.clinic_id
        AND s.id=NEW.supplier_id AND s.archived_at IS NULL AND s.name=NEW.supplier_reference COLLATE BINARY
    ));
END;
CREATE TRIGGER check_supplier_at_issue BEFORE UPDATE OF status ON procurement_orders
WHEN OLD.status='draft' AND NEW.status='issued' AND NEW.supplier_id IS NOT NULL BEGIN
  SELECT RAISE(ABORT,'SUPPLIER_UNAVAILABLE') WHERE NOT EXISTS(
    SELECT 1 FROM procurement_suppliers s WHERE s.org_id=NEW.org_id AND s.clinic_id=NEW.clinic_id
      AND s.id=NEW.supplier_id AND s.archived_at IS NULL
  );
END;

CREATE TABLE command_attendance (
  org_id TEXT NOT NULL,
  clinic_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  shift_day TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  checked_in_at TEXT NOT NULL,
  checked_in_by TEXT NOT NULL,
  punctuality TEXT NOT NULL CHECK(punctuality IN ('on-time','late','after-cutoff')),
  checked_out_at TEXT,
  checked_out_by TEXT,
  PRIMARY KEY(org_id,clinic_id,user_id,shift_day),
  CHECK(starts_at<ends_at AND checked_in_at<ends_at),
  CHECK(checked_out_at IS NULL OR checked_out_at>=checked_in_at),
  FOREIGN KEY(org_id,clinic_id) REFERENCES clinics(org_id,id),
  FOREIGN KEY(org_id,user_id) REFERENCES users(org_id,id),
  FOREIGN KEY(org_id,checked_in_by) REFERENCES users(org_id,id),
  FOREIGN KEY(org_id,checked_out_by) REFERENCES users(org_id,id)
);
CREATE INDEX attendance_clinic_live ON command_attendance(org_id,clinic_id,ends_at) WHERE checked_out_at IS NULL;

-- Legacy expenses retain their existing reporting treatment and have no journal link.
ALTER TABLE command_expenses ADD COLUMN booked_clinic_id TEXT;
ALTER TABLE command_expenses ADD COLUMN recorded_by TEXT;
ALTER TABLE command_expenses ADD COLUMN voided_by TEXT;
ALTER TABLE command_expenses ADD COLUMN series_id TEXT;
CREATE UNIQUE INDEX one_expense_per_occurrence ON command_expenses(org_id,series_id,expense_date)
WHERE series_id IS NOT NULL;

CREATE TRIGGER post_command_expense AFTER INSERT ON command_expenses
WHEN NEW.booked_clinic_id IS NOT NULL BEGIN
  INSERT INTO journals(org_id,id,clinic_id,ref_type,ref_id,date,status)
  VALUES(NEW.org_id,NEW.id,NEW.booked_clinic_id,'command-expense',NEW.id,NEW.expense_date,'draft');
  INSERT INTO journal_lines(org_id,id,journal_id,account,debit_paise,credit_paise) VALUES
    (NEW.org_id,NEW.id || ':cost',NEW.id,'operating_expense',NEW.amount_paise-NEW.tax_paise,0),
    (NEW.org_id,NEW.id || ':payable',NEW.id,'accounts_payable',0,NEW.amount_paise);
  INSERT INTO journal_lines(org_id,id,journal_id,account,debit_paise,credit_paise)
  SELECT NEW.org_id,NEW.id || ':tax',NEW.id,'expense_tax',NEW.tax_paise,0 WHERE NEW.tax_paise>0;
  UPDATE journals SET status='posted' WHERE org_id=NEW.org_id AND id=NEW.id;
END;

CREATE TRIGGER reverse_command_expense AFTER UPDATE OF voided_at ON command_expenses
WHEN OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL BEGIN
  SELECT RAISE(ABORT,'PERIOD_LOCKED') WHERE OLD.expense_date<=COALESCE(
    (SELECT lock_date FROM accounting_settings WHERE org_id=OLD.org_id),'');
  INSERT INTO journals(org_id,id,clinic_id,ref_type,ref_id,date,status)
  SELECT org_id,id || ':reversal',clinic_id,'command-expense-reversal',NEW.id,date(NEW.voided_at,'+330 minutes'),'draft'
  FROM journals WHERE org_id=OLD.org_id AND ref_type='command-expense' AND ref_id=OLD.id AND status='posted';
  INSERT INTO journal_lines(org_id,id,journal_id,account,debit_paise,credit_paise)
  SELECT l.org_id,l.id || ':reversal',j.id || ':reversal',l.account,l.credit_paise,l.debit_paise
  FROM journals j JOIN journal_lines l ON l.org_id=j.org_id AND l.journal_id=j.id
  WHERE j.org_id=OLD.org_id AND j.ref_type='command-expense' AND j.ref_id=OLD.id AND j.status='posted';
  UPDATE journals SET status='posted' WHERE org_id=OLD.org_id AND id=OLD.id || ':reversal';
END;

CREATE TRIGGER prescription_ayush_review_current BEFORE INSERT ON signed_prescriptions BEGIN
  SELECT RAISE(ABORT,'AYUSH_REVIEW_CHANGED') WHERE
    COALESCE(json_extract(NEW.clinical_snapshot_json,'$.ayushVersion'),0) <> COALESCE((
      SELECT version FROM ayush_case_notes WHERE org_id=NEW.org_id AND clinic_id=NEW.clinic_id
        AND encounter_id=NEW.encounter_id AND practitioner_id=NEW.signed_by
    ),0);
END;

CREATE TABLE casualty_referral_acknowledgements (
  org_id TEXT NOT NULL,
  clinic_id TEXT NOT NULL,
  encounter_id TEXT NOT NULL,
  referred_at TEXT NOT NULL,
  acknowledged_by TEXT NOT NULL,
  acknowledged_at TEXT NOT NULL,
  PRIMARY KEY(org_id,clinic_id,encounter_id,referred_at,acknowledged_by),
  FOREIGN KEY(org_id,clinic_id) REFERENCES clinics(org_id,id),
  FOREIGN KEY(org_id,encounter_id) REFERENCES encounters(org_id,id),
  FOREIGN KEY(org_id,acknowledged_by) REFERENCES users(org_id,id)
);
