-- Manual migration for a later cutover. The preview does not run this file.
BEGIN;
ALTER TABLE point_events ADD COLUMN IF NOT EXISTS external_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS point_events_external_ref_unique ON point_events(external_ref);

CREATE TABLE IF NOT EXISTS donetick_sync_progress (
  instance text PRIMARY KEY,
  cutover timestamptz NOT NULL,
  checked_until timestamptz NOT NULL
);
COMMIT;
