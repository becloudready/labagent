-- A class section (cohort) can have several labs, each on its own platform. cohorts.lab_slug and cohorts.platform stay as the FIRST lab,
-- so older code and rows keep working; cohort_labs is the list. A class with no rows here falls back to that first lab.
CREATE TABLE IF NOT EXISTS cohort_labs (
  cohort_id TEXT NOT NULL REFERENCES cohorts(id) ON DELETE CASCADE,
  lab_slug TEXT NOT NULL REFERENCES labs(slug),
  platform TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (cohort_id, lab_slug)
);
CREATE INDEX IF NOT EXISTS idx_cohort_labs_lab ON cohort_labs(lab_slug);

INSERT OR IGNORE INTO cohort_labs (cohort_id, lab_slug, platform, position)
  SELECT id, lab_slug, platform, 0 FROM cohorts;
