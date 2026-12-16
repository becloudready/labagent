-- A GPU session is a pool of slots: one JupyterLab per MIG slice, each with its own login. `slot` is the pool name of the login (lab-01, lab-02, ...),
-- which learner_label stops showing once the slot is given to someone. `retired_at` marks a slot whose login was opened by a person who has since
-- been taken off it: that login still works on the machine, so the slot is not handed to anyone else until the machine is destroyed.
ALTER TABLE credentials ADD COLUMN slot TEXT;
ALTER TABLE credentials ADD COLUMN retired_at TEXT;
