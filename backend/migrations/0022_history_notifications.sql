CREATE INDEX patient_encounter_history ON encounters(org_id,patient_id,created_at DESC,id DESC);
CREATE INDEX patient_encounter_reviews ON encounters(org_id,patient_id,reviewed_at DESC,id DESC)
  WHERE reviewed_at IS NOT NULL;
CREATE INDEX patient_check_in_history ON patient_check_ins(org_id,patient_id,created_at DESC,day DESC);

CREATE TABLE operational_notifications (
  sequence INTEGER PRIMARY KEY,
  org_id TEXT NOT NULL,
  clinic_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('pharmacy','low_stock')),
  reference_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  amount_paise INTEGER CHECK(amount_paise>=0),
  stock_units INTEGER CHECK(stock_units BETWEEN 0 AND 10),
  UNIQUE(org_id,sequence),
  FOREIGN KEY(org_id,clinic_id) REFERENCES clinics(org_id,id),
  CHECK((kind='pharmacy' AND amount_paise IS NOT NULL AND stock_units IS NULL)
     OR (kind='low_stock' AND stock_units IS NOT NULL AND amount_paise IS NULL))
);
CREATE INDEX operational_notifications_clinic_recent ON operational_notifications(org_id,clinic_id,sequence DESC);
CREATE UNIQUE INDEX operational_notifications_sale_once ON operational_notifications(org_id,reference_id)
  WHERE kind='pharmacy';

CREATE TABLE operational_notification_reads (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  notification_sequence INTEGER NOT NULL,
  PRIMARY KEY(org_id,user_id,notification_sequence),
  FOREIGN KEY(org_id,notification_sequence) REFERENCES operational_notifications(org_id,sequence) ON DELETE CASCADE,
  FOREIGN KEY(org_id,user_id) REFERENCES users(org_id,id)
);

-- A completed sale has already passed the payment, posted journal, and
-- dispensing guards. The event commits or rolls back with that same sale.
CREATE TRIGGER operational_notification_sale AFTER UPDATE OF status ON sales
WHEN OLD.status='pending' AND NEW.status='completed' BEGIN
  INSERT INTO operational_notifications(org_id,clinic_id,kind,reference_id,created_at,amount_paise)
  VALUES(NEW.org_id,NEW.clinic_id,'pharmacy',NEW.id,NEW.created_at,NEW.total_paise);
END;

-- Use physical units, not temporary reservations. An eligible batch emits
-- once when stock crosses the alert threshold, and can alert again after restock.
CREATE TRIGGER operational_notification_stock AFTER UPDATE OF qty_units ON inventory_batches
WHEN OLD.qty_units>10 AND NEW.qty_units<=10 AND NEW.expiry>=date('now') BEGIN
  INSERT INTO operational_notifications(org_id,clinic_id,kind,reference_id,created_at,stock_units)
  VALUES(NEW.org_id,NEW.clinic_id,'low_stock',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NEW.qty_units);
END;
