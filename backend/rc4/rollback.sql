-- Access rollback only. Run after stopping RC4, before restoring the previous stack.
BEGIN;
SET LOCAL lock_timeout='5s';
DO $$
BEGIN
 IF current_database() <> 'family_organizer' OR current_user <> 'family'
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Unexpected database or administrator'; END IF;
 IF EXISTS(SELECT FROM pg_stat_activity WHERE usename IN ('family_app','family_migrate'))
 THEN RAISE EXCEPTION 'Stop application and migration first'; END IF;
 IF to_regclass('public.heating_commands') IS NOT NULL THEN IF
    EXISTS (SELECT FROM public.heating_commands)
 THEN RAISE EXCEPTION 'Reconcile command history before rollback'; END IF; END IF;
END $$;
ALTER ROLE family_app NOLOGIN;
ALTER ROLE family_migrate NOLOGIN;
COMMIT;
