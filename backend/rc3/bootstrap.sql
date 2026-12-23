-- One-time administrator operation on the dedicated family_organizer database.
-- Run with ON_ERROR_STOP. Assign new passwords separately using psql \password.
BEGIN;
SET LOCAL lock_timeout='5s';
DO $$
BEGIN
 IF current_database() <> 'family_organizer' OR current_user <> 'family'
 THEN RAISE EXCEPTION 'Unexpected database or administrator'; END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE ROLE family_migrate LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
CREATE ROLE family_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO family_migrate;
GRANT USAGE ON SCHEMA public TO family_app;
GRANT CONNECT ON DATABASE family_organizer TO family_migrate, family_app;
ALTER ROLE family_app IN DATABASE family_organizer SET search_path = public;
ALTER ROLE family_migrate IN DATABASE family_organizer SET search_path = public;
-- ALTER TABLE transfers owned SERIAL sequences with their table.
DO $$
DECLARE t record;
BEGIN
 FOR t IN SELECT tablename,tableowner FROM pg_tables WHERE schemaname='public' LOOP
   IF t.tableowner <> 'family' OR t.tablename NOT IN (
    'users','task_templates','task_instances','point_events','rewards','reward_claims',
    'calendar_cache','widget_config','calendar_visibility','widget_cache','external_events',
    'timetables','timetable_subject_colors','birthdays','heating_gateways','heating_devices',
    'heating_control','heating_commands','practice_rounds','practice_steps','donetick_sync_progress',
    'family_shop','donetick_rollover','donetick_skips','family_absences','donetick_board',
    'donetick_pilot_requests','donetick_kiosk')
   THEN RAISE EXCEPTION 'Unexpected table or owner in public'; END IF;
   EXECUTE format('ALTER TABLE public.%I OWNER TO family_migrate', t.tablename);
 END LOOP;
END $$;
COMMIT;
