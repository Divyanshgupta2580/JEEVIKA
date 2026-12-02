CREATE INDEX IF NOT EXISTS journal_lines_by_journal
  ON journal_lines (org_id, journal_id);

CREATE INDEX IF NOT EXISTS posted_journals_by_date
  ON journals (org_id, date, clinic_id) WHERE status = 'posted';
