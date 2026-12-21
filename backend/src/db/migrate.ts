import { pool } from './pool';
import { migrate } from './migration';

async function main() {
  const client = await pool.connect();
  try {
    await migrate(client);
    console.log('RC3 migration completed');
  } finally {
    client.release();
  }
}
main().catch(e => {
  console.error('Migration failed', e?.code ?? 'check database role and schema');
  process.exitCode = 1;
}).finally(() => pool.end());
