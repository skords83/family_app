-- Before the first v2 report only. Run after schema migration as the application role.
-- Missing tables, insufficient visibility, or any result other than EMPTY block admission.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';
SET LOCAL row_security = off;
SELECT CASE
 WHEN EXISTS (SELECT 1 FROM public.heating_commands WHERE scope='local:loki')
   OR EXISTS (SELECT 1 FROM public.heating_control WHERE scope='local:loki'
      AND (snapshot IS NOT NULL OR journal_hash IS NOT NULL OR received_at IS NOT NULL
           OR conflict IS NOT NULL OR last_action IS NOT NULL))
 THEN 'STOP_HISTORY' ELSE 'EMPTY' END AS initial_scope,
 (SELECT count(*) FROM public.heating_commands WHERE scope='local:loki') AS commands,
 (SELECT count(*) FROM public.heating_commands WHERE scope='local:loki'
   AND status IN ('queued','offered','pending','unresolved')) AS open_commands,
 (SELECT bool_or(rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    FROM pg_roles WHERE pg_has_role(current_user,oid,'MEMBER')) AS elevated_role,
 (to_regclass('heating_control')='public.heating_control'::regclass
   AND to_regclass('heating_commands')='public.heating_commands'::regclass) AS expected_schema;
ROLLBACK;
