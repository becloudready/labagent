-- The address of each JupyterLab on a machine, for machines reported by `npm run sync:instances` (a VM has one per lab, a container has one).
-- URLs only: the passwords and tokens never come here.
CREATE TABLE IF NOT EXISTS instance_links (
  instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  lab         TEXT NOT NULL,
  url         TEXT NOT NULL,
  position    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (instance_id, lab)
);
