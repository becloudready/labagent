-- GPU notebook sessions: the hourly price the cloud actually charged, reported by labagent once the machine exists.
-- NULL until then (and for every other lab). cost_estimate_cents is recomputed from it.
ALTER TABLE instances ADD COLUMN hourly_cents INTEGER;
