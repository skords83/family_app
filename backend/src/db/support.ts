export const supportSchema = `
CREATE TABLE IF NOT EXISTS family_absences(
 child text NOT NULL,day date NOT NULL,mode text NOT NULL,period uuid NOT NULL,PRIMARY KEY(child,day));
CREATE TABLE IF NOT EXISTS donetick_board (origin text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS donetick_pilot_requests(
 origin text NOT NULL, chore bigint NOT NULL, version bigint NOT NULL,
 action text NOT NULL, state text NOT NULL DEFAULT 'unknown', created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(origin,chore,version));
CREATE TABLE IF NOT EXISTS donetick_kiosk (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 device_hash text NOT NULL, session_hash text NOT NULL);
`;
