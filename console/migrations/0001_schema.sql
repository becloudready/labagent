-- labagent console schema. Applied by wrangler (D1) and by lib/localdb.ts (tests, offline scripts). All statements are idempotent.
-- Timestamps are ISO 8601 UTC strings. Money is integer US cents. JSON columns hold text.
-- No plaintext secret is ever stored: credentials.ciphertext is RSA-OAEP output from labagent, and jobs.result has secrets removed.

-- Users seen through the shared Launchpad sign-in. The cookie is the source of truth for role; this row is a cache for joins and display.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,                 -- Launchpad user id
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  launchpad_role TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('learner','instructor','admin')),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

-- Seeded from `labagent packs --json` (npm run labs:sync). Do not edit by hand.
CREATE TABLE IF NOT EXISTS labs (
  slug TEXT PRIMARY KEY,               -- labagent pack id
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  platforms TEXT NOT NULL DEFAULT '[]',          -- JSON array, first entry is the default
  cost_tier TEXT NOT NULL DEFAULT 'unknown',     -- free | low | metered | unknown
  params TEXT NOT NULL DEFAULT '[]',             -- JSON array of {name, default, help, required}
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cohorts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  instructor_id TEXT NOT NULL REFERENCES users(id),
  lab_slug TEXT NOT NULL REFERENCES labs(slug),
  platform TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  budget_cap_cents INTEGER NOT NULL DEFAULT 0 CHECK (budget_cap_cents >= 0),
  max_hours_per_session INTEGER NOT NULL DEFAULT 4 CHECK (max_hours_per_session BETWEEN 1 AND 24),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','active','ended')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cohorts_instructor ON cohorts(instructor_id);

-- Learners are enrolled by email and linked to a user when they first sign in.
CREATE TABLE IF NOT EXISTS enrollments (
  id TEXT PRIMARY KEY,
  cohort_id TEXT NOT NULL REFERENCES cohorts(id) ON DELETE CASCADE,
  learner_email TEXT NOT NULL,
  learner_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (cohort_id, learner_email)
);
CREATE INDEX IF NOT EXISTS idx_enrollments_learner ON enrollments(learner_id);

-- Ciphertext only. Decrypted server-side for the owner or their instructor, and every reveal is an event.
CREATE TABLE IF NOT EXISTS credentials (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  learner_label TEXT NOT NULL,         -- the labagent user the secret belongs to
  learner_id TEXT REFERENCES users(id),-- the console user that label maps to, so only they (or their instructor) can reveal it
  url TEXT,                            -- that learner's own address (a shared cohort instance has one per learner)
  kind TEXT NOT NULL,                  -- e.g. ide_password, console_password
  ciphertext TEXT NOT NULL,            -- base64 RSA-OAEP SHA-256
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_credentials_instance ON credentials(instance_id);

CREATE TABLE IF NOT EXISTS instances (
  id TEXT PRIMARY KEY,
  owner_id TEXT REFERENCES users(id),            -- the learner; NULL for a shared cohort instance
  cohort_id TEXT REFERENCES cohorts(id),
  enrollment_id TEXT REFERENCES enrollments(id), -- set for a per-learner instance in a cohort; NULL for a solo or shared one
  lab_slug TEXT NOT NULL REFERENCES labs(slug),
  labagent_name TEXT NOT NULL UNIQUE,            -- the --name given to labagent, also the resource suffix
  platform TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','launching','running','idle','stopped','failed','destroyed')),
  url TEXT,
  credential_id TEXT REFERENCES credentials(id),
  started_at TEXT,
  expires_at TEXT,
  hours INTEGER NOT NULL DEFAULT 4,              -- hard cap passed to labagent: the cloud stops the lab at this point whatever the console says
  initial_hours INTEGER NOT NULL DEFAULT 2,      -- first session length; Extend moves expires_at up to the hard cap
  cost_estimate_cents INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_instances_owner ON instances(owner_id);
CREATE INDEX IF NOT EXISTS idx_instances_cohort ON instances(cohort_id);
CREATE INDEX IF NOT EXISTS idx_instances_expiry ON instances(status, expires_at);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,                           -- also the run_id sent to the runner
  type TEXT NOT NULL CHECK (type IN ('launch','destroy','provision','sweep','offboard','reset')),
  input TEXT NOT NULL DEFAULT '{}',              -- JSON job document, without secrets
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','submitted','running','succeeded','partial','failed','cancelled')),
  runner TEXT NOT NULL,                          -- github-actions | modal | local
  runner_run_id TEXT,
  result TEXT,                                   -- JSON envelope with secrets removed
  log_key TEXT,                                  -- R2 key
  instance_id TEXT REFERENCES instances(id),
  cohort_id TEXT REFERENCES cohorts(id),
  dedupe_key TEXT,                               -- makes queueing idempotent, e.g. destroy:<instance id>
  created_by TEXT NOT NULL,                      -- user id, or 'system' for the cleanup cron
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  fetched_at TEXT,                               -- set when the runner fetched the job document; it can fetch it once
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_instance ON jobs(instance_id);
-- At most one open job per dedupe key, so a re-run of the cleanup cron cannot queue the same destroy twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_open_dedupe ON jobs(dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('queued','submitted','running');

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,                        -- user id, or 'system'
  actor_email TEXT,
  action TEXT NOT NULL,                          -- e.g. instance.launch, credential.reveal, cohort.create
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details TEXT NOT NULL DEFAULT '{}',            -- JSON, never a secret
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_time ON events(created_at);
CREATE INDEX IF NOT EXISTS idx_events_entity ON events(entity_type, entity_id);
