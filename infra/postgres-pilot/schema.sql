-- Disposable synthetic parity pilot. Run through verify.sh with a fresh cluster.
CREATE ROLE jeevika_pilot_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE SCHEMA jeevika_pilot;
SET search_path = jeevika_pilot, pg_catalog;

CREATE TABLE patients (
  org_id text NOT NULL,
  patient_id text NOT NULL,
  PRIMARY KEY (org_id, patient_id)
);
CREATE TABLE consents (
  org_id text NOT NULL,
  patient_id text NOT NULL,
  purpose text NOT NULL,
  granted boolean NOT NULL,
  PRIMARY KEY (org_id, patient_id, purpose),
  FOREIGN KEY (org_id, patient_id) REFERENCES patients (org_id, patient_id)
);
CREATE TABLE encounters (
  org_id text NOT NULL,
  patient_id text NOT NULL,
  encounter_id text NOT NULL,
  PRIMARY KEY (org_id, encounter_id),
  FOREIGN KEY (org_id, patient_id) REFERENCES patients (org_id, patient_id)
);
CREATE TABLE stock (
  org_id text NOT NULL,
  batch_id text NOT NULL,
  expires_on date NOT NULL,
  units integer NOT NULL CHECK (units >= 0),
  PRIMARY KEY (org_id, batch_id)
);
CREATE INDEX stock_fefo ON stock (org_id, expires_on, batch_id) WHERE units > 0;
CREATE TABLE journals (
  org_id text NOT NULL,
  request_id text NOT NULL,
  debit_paise bigint NOT NULL CHECK (debit_paise > 0),
  credit_paise bigint NOT NULL CHECK (debit_paise = credit_paise),
  PRIMARY KEY (org_id, request_id)
);

-- The caller must derive org_id from verified identity and bind it with set_config
-- in the transaction before accessing the database. The role can set its own
-- context, so these policies defend against application scoping omissions.
DO $migration$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['patients', 'consents', 'encounters', 'stock', 'journals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format($policy$
      CREATE POLICY tenant_scope ON %I TO jeevika_pilot_app
      USING (org_id = nullif(current_setting('jeevika.org_id', true), ''))
      WITH CHECK (org_id = nullif(current_setting('jeevika.org_id', true), ''))
    $policy$, relation);
  END LOOP;
END
$migration$;

CREATE POLICY consented_encounters ON encounters AS RESTRICTIVE FOR SELECT TO jeevika_pilot_app
  USING (EXISTS (
    SELECT 1 FROM consents AS consent
    WHERE consent.org_id = encounters.org_id AND consent.patient_id = encounters.patient_id
      AND consent.purpose = 'treatment' AND consent.granted
  ));

GRANT USAGE ON SCHEMA jeevika_pilot TO jeevika_pilot_app;
GRANT SELECT ON patients, consents, encounters, stock, journals TO jeevika_pilot_app;
GRANT UPDATE (granted) ON consents TO jeevika_pilot_app;
GRANT UPDATE (units) ON stock TO jeevika_pilot_app;
GRANT INSERT ON journals TO jeevika_pilot_app;
