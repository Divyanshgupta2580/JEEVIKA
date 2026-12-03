SET search_path = jeevika_pilot, pg_catalog;
INSERT INTO patients VALUES ('synthetic-a', 'shared'), ('synthetic-b', 'shared');
INSERT INTO consents VALUES ('synthetic-a', 'shared', 'treatment', true), ('synthetic-b', 'shared', 'treatment', false);
INSERT INTO encounters VALUES ('synthetic-a', 'shared', 'visit'), ('synthetic-b', 'shared', 'visit');
INSERT INTO stock VALUES ('synthetic-a', 'early', DATE '2099-01-01', 1),
  ('synthetic-a', 'later', DATE '2099-02-01', 5), ('synthetic-b', 'early', DATE '2099-01-01', 4);

SET ROLE jeevika_pilot_app;
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT FROM patients) OR EXISTS (SELECT FROM stock) THEN
    RAISE EXCEPTION 'missing tenant context allowed access';
  END IF;
END $$;
SELECT set_config('jeevika.org_id', 'synthetic-missing', true);
DO $$ BEGIN
  IF EXISTS (SELECT FROM patients) THEN RAISE EXCEPTION 'unknown tenant saw patients'; END IF;
END $$;
ROLLBACK;

BEGIN;
SELECT set_config('jeevika.org_id', 'synthetic-a', true);
DO $$
DECLARE picked text;
BEGIN
  IF (SELECT count(*) FROM patients) <> 1 OR (SELECT count(*) FROM encounters) <> 1 THEN
    RAISE EXCEPTION 'expected own patient and consented history';
  END IF;
  IF EXISTS (SELECT FROM stock WHERE org_id = 'synthetic-b') THEN
    RAISE EXCEPTION 'cross-tenant stock visible';
  END IF;
  SELECT batch_id INTO STRICT picked FROM stock
    WHERE units > 0 AND expires_on > current_date ORDER BY expires_on, batch_id LIMIT 1 FOR UPDATE;
  IF picked <> 'early' THEN RAISE EXCEPTION 'FEFO ordering failed'; END IF;
  UPDATE stock SET units = units - 1 WHERE batch_id = picked AND units > 0;
  INSERT INTO journals VALUES ('synthetic-a', 'request', 4200, 4200) ON CONFLICT DO NOTHING;
  INSERT INTO journals VALUES ('synthetic-a', 'request', 4200, 4200) ON CONFLICT DO NOTHING;
  IF (SELECT sum(debit_paise) FROM journals) <> 4200 THEN
    RAISE EXCEPTION 'journal replay changed amount';
  END IF;
  BEGIN
    INSERT INTO journals VALUES ('synthetic-b', 'invalid-scope', 1, 1);
    RAISE EXCEPTION 'cross-tenant insert accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO journals VALUES ('synthetic-a', 'invalid-balance', 2, 1);
    RAISE EXCEPTION 'unbalanced posting accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE consents SET granted = false WHERE patient_id = 'shared';
  IF EXISTS (SELECT FROM encounters) THEN RAISE EXCEPTION 'revoked consent still grants access'; END IF;
END $$;
COMMIT;

-- Reuse the same session, as a transaction pool could reuse its server connection.
DO $$ BEGIN
  IF EXISTS (SELECT FROM patients) OR EXISTS (SELECT FROM journals) THEN
    RAISE EXCEPTION 'committed context survived transaction';
  END IF;
END $$;
BEGIN;
SELECT set_config('jeevika.org_id', 'synthetic-b', true);
DO $$ BEGIN
  IF (SELECT units FROM stock WHERE batch_id = 'early') <> 4 OR EXISTS (SELECT FROM journals) THEN
    RAISE EXCEPTION 'first tenant affected second tenant';
  END IF;
  IF EXISTS (SELECT FROM encounters) THEN RAISE EXCEPTION 'unconsented history visible'; END IF;
END $$;
ROLLBACK;
DO $$ BEGIN
  IF EXISTS (SELECT FROM patients) THEN RAISE EXCEPTION 'rolled back context survived transaction'; END IF;
END $$;
