import type { Pool } from 'pg';

type Query = Pick<Pool, 'query'>;
export async function assertRole(db: Query, migration: boolean) {
  const role = migration ? 'family_migrate' : 'family_app';
  const { rows } = await db.query(`
    SELECT current_user = $1 AND session_user = current_user
      AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
      AND NOT has_database_privilege(current_database(), 'CREATE')
      AND has_schema_privilege('public', 'CREATE') = $2
      AND current_schema() = 'public'
      AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='public' AND nspowner=r.oid)
      AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind IN ('r','p','S')
          AND c.relowner=r.oid AND NOT $2)
      AS ok FROM pg_roles r WHERE rolname=current_user`, [role, migration]);
  if (rows[0]?.ok !== true) throw Error('Unexpected database role or privileges');
}

export async function assertRuntime(db: Query) {
  await assertRole(db, false);
  const marker = await db.query("SELECT version FROM public.family_schema WHERE version = 3");
  if (!marker.rowCount && !marker.rows.length) throw Error('RC3 migration missing');
}
