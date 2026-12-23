// One lock row per installation/gateway. Keep v1 telemetry completely independent.
export const controlSchema = `
CREATE TABLE IF NOT EXISTS heating_control (
 scope text PRIMARY KEY, snapshot jsonb, received_at timestamptz, journal_hash text,
 conflict text, last_action timestamptz
);
CREATE TABLE IF NOT EXISTS heating_commands (
 command_id uuid PRIMARY KEY, scope text NOT NULL REFERENCES heating_control(scope),
 actor uuid NOT NULL, request_key uuid NOT NULL, payload jsonb NOT NULL,
 created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, offered_at timestamptz,
 status text NOT NULL, result jsonb, UNIQUE(scope,request_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS heating_one_open ON heating_commands(scope)
 WHERE status IN ('queued','offered','pending','unresolved');
CREATE INDEX IF NOT EXISTS heating_recent ON heating_commands(scope,created_at DESC);
`;
