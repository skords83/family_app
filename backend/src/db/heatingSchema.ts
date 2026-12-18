// One latest observation per device. No telemetry history.
export const heatingSchema = `
CREATE TABLE IF NOT EXISTS heating_gateways (
  family_id text NOT NULL, gateway_id text NOT NULL, sent_at timestamptz NOT NULL,
  PRIMARY KEY (family_id, gateway_id)
);
CREATE TABLE IF NOT EXISTS heating_devices (
  family_id text NOT NULL, gateway_id text NOT NULL, device_id text NOT NULL,
  observed_at timestamptz NOT NULL, state jsonb NOT NULL,
  PRIMARY KEY (family_id, gateway_id, device_id),
  FOREIGN KEY (family_id, gateway_id) REFERENCES heating_gateways(family_id, gateway_id)
);
`;
