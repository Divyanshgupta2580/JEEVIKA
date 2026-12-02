CREATE TABLE billing_checkouts (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  plan_version TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK(typeof(amount_paise)='integer' AND amount_paise>=100),
  currency TEXT NOT NULL CHECK(currency='INR'),
  term_seconds INTEGER NOT NULL CHECK(typeof(term_seconds)='integer' AND term_seconds>0),
  provider_order TEXT UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('creating','pending','failed','cancelled','paid')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  PRIMARY KEY(org_id,id),
  UNIQUE(org_id,actor_id,request_key),
  FOREIGN KEY(org_id,actor_id) REFERENCES users(org_id,id)
);
CREATE INDEX billing_checkouts_recent ON billing_checkouts(org_id,created_at DESC);
CREATE TABLE billing_subscriptions (
  org_id TEXT NOT NULL PRIMARY KEY,
  plan_version TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL CHECK(ends_at>starts_at),
  cancel_requested_at INTEGER,
  cancel_requested_by TEXT,
  FOREIGN KEY(org_id,cancel_requested_by) REFERENCES users(org_id,id)
);
CREATE TABLE billing_payments (
  org_id TEXT NOT NULL,
  checkout_id TEXT NOT NULL,
  provider_payment TEXT NOT NULL UNIQUE,
  amount_paise INTEGER NOT NULL CHECK(typeof(amount_paise)='integer' AND amount_paise>=100),
  currency TEXT NOT NULL CHECK(currency='INR'),
  verified_at INTEGER NOT NULL,
  PRIMARY KEY(org_id,checkout_id),
  FOREIGN KEY(org_id,checkout_id) REFERENCES billing_checkouts(org_id,id)
);
CREATE TRIGGER billing_checkout_one_payment BEFORE INSERT ON billing_payments BEGIN
  SELECT RAISE(ABORT,'BILLING_PAYMENT_MISMATCH') WHERE EXISTS (
    SELECT 1 FROM billing_payments WHERE org_id=NEW.org_id AND checkout_id=NEW.checkout_id
      AND provider_payment<>NEW.provider_payment
  );
END;
CREATE TRIGGER billing_grant_paid_period AFTER INSERT ON billing_payments BEGIN
  UPDATE billing_checkouts SET state='paid'
  WHERE org_id=NEW.org_id AND id=NEW.checkout_id AND provider_order IS NOT NULL
    AND amount_paise=NEW.amount_paise AND currency=NEW.currency AND state<>'paid';
  SELECT RAISE(ABORT,'BILLING_PAYMENT_MISMATCH') WHERE changes()<>1;
  INSERT INTO billing_subscriptions(org_id,plan_version,starts_at,ends_at)
  SELECT org_id,plan_version,NEW.verified_at,NEW.verified_at+term_seconds
  FROM billing_checkouts WHERE org_id=NEW.org_id AND id=NEW.checkout_id
  ON CONFLICT(org_id) DO UPDATE SET
    plan_version=excluded.plan_version,
    starts_at=CASE WHEN billing_subscriptions.ends_at>excluded.starts_at
      THEN billing_subscriptions.starts_at ELSE excluded.starts_at END,
    ends_at=MAX(billing_subscriptions.ends_at,excluded.starts_at)+excluded.ends_at-excluded.starts_at,
    cancel_requested_at=CASE WHEN billing_subscriptions.ends_at<=excluded.starts_at
      THEN NULL ELSE billing_subscriptions.cancel_requested_at END,
    cancel_requested_by=CASE WHEN billing_subscriptions.ends_at<=excluded.starts_at
      THEN NULL ELSE billing_subscriptions.cancel_requested_by END;
END;

CREATE TABLE billing_webhook_receipts (
  org_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  checkout_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY(org_id,event_id),
  FOREIGN KEY(org_id,checkout_id) REFERENCES billing_checkouts(org_id,id)
);
CREATE TRIGGER billing_webhook_receipt_immutable BEFORE UPDATE ON billing_webhook_receipts
WHEN OLD.checkout_id<>NEW.checkout_id OR OLD.payload_hash<>NEW.payload_hash BEGIN
  SELECT RAISE(ABORT,'BILLING_EVENT_CONFLICT');
END;
