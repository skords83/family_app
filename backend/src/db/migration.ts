import type { PoolClient } from 'pg';
import { schema } from './schema';
import { shopSchema } from '../lib/shop';
import { rolloverSchema } from '../jobs/donetickRollover';
import { supportSchema } from './support';
import { assertRole } from './roles';

export const migrationSQL = [schema, shopSchema, rolloverSchema, supportSchema].join('\n');
const tables = Array.from(migrationSQL.matchAll(/CREATE TABLE IF NOT EXISTS ([a-z_]+)\s*\(/g),
  m => 'public.' + m[1]);
if (tables.length !== 28 || new Set(tables).size !== tables.length)
  throw Error('Review migration grants after schema change');

export const finishSQL = `
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${tables.join(',')} TO family_app;
  GRANT USAGE ON SEQUENCE public.calendar_cache_id_seq, public.widget_config_id_seq,
    public.widget_cache_id_seq TO family_app;
  CREATE TABLE IF NOT EXISTS public.family_schema(version integer PRIMARY KEY);
  INSERT INTO public.family_schema VALUES (3) ON CONFLICT DO NOTHING;
  GRANT SELECT ON public.family_schema TO family_app;
`;

export async function migrate(client: Pick<PoolClient,'query'>) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query('SELECT pg_advisory_xact_lock(726003)');
    await assertRole(client, true);
    await client.query(migrationSQL);
    await client.query(finishSQL);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  }
}
