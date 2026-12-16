-- People layer ported from the Launchpad LMS: departments, a directory keyed by email, and department/description on class sections (cohorts).
-- The sign-in cookie still owns each person's role. The directory holds who they are and who they report to, and can be filled in before anyone signs in.

CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  head_email TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS people (
  email TEXT PRIMARY KEY,              -- lower case; joins to users.email once the person has signed in
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL DEFAULT '',
  department_id TEXT REFERENCES departments(id),
  manager_email TEXT,                  -- another person's email; drives the manager's team view
  job_title TEXT,
  employee_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_people_department ON people(department_id);
CREATE INDEX IF NOT EXISTS idx_people_manager ON people(manager_email);

ALTER TABLE cohorts ADD COLUMN description TEXT;
ALTER TABLE cohorts ADD COLUMN department_id TEXT REFERENCES departments(id);
