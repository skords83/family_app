const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {browserOrigin} = require('../dist/lib/httpPolicy');
const {migrate,migrationSQL} = require('../dist/db/migration');
const {assertRuntime} = require('../dist/db/roles');
test('production requires one canonical HTTPS origin', () => {
  for (const origin of [undefined,'*','https://bad.test/path','http://bad.test','https://u@bad.test'])
    assert.throws(()=>browserOrigin({NODE_ENV:'production',CORS_ORIGIN:origin}));
  const origin='https://family.skords.de';
  assert.equal(browserOrigin({NODE_ENV:'production',CORS_ORIGIN:origin}),origin);
});
for (const upgrade of [false,true]) test('RC3 role separation, rollback and migration, upgrade='+upgrade,
 {skip: process.env.TEST_PGLITE !== '1'}, async t=>{
  const {PGlite}=require('./database.cjs');
  // A real PostgreSQL test instance (TEST_PG_URL) ships pgcrypto; PGlite needs the contrib module.
  const db=process.env.TEST_PG_URL ? new PGlite()
    : new PGlite({extensions:{pgcrypto:require('@electric-sql/pglite/contrib/pgcrypto').pgcrypto}});
  t.after(()=>db.close());
  // PGlite uses a built-in postgres DB; the bridge creates one database per test. Administrator: postgres.
  const setup=readFileSync(__dirname+'/../rc3/bootstrap.sql','utf8')
    .replaceAll('family_organizer',db.database ?? 'postgres').replaceAll("'family'","'postgres'");
  const client={query: (sql,args)=> args ? db.query(sql,args) : db.exec(sql)};
  if(upgrade){
    await db.exec(migrationSQL);
    await db.exec("INSERT INTO users(name,role) VALUES ('Fixture','child'); DROP TABLE heating_commands,heating_control");
  }
  await db.exec(setup);
  await assert.rejects(assertRuntime(db));
  await db.exec('SET SESSION AUTHORIZATION family_migrate');
  await assert.rejects(migrate({query:(sql,args)=>sql.includes('GRANT SELECT')? Promise.reject(Error('fault')):client.query(sql,args)}),/fault/);
  assert.equal((await db.query("SELECT to_regclass('heating_control') AS t")).rows[0].t,null);
  await migrate(client);
  await migrate(client);
  await assert.rejects(assertRuntime(db));
  await db.exec('RESET SESSION AUTHORIZATION; SET SESSION AUTHORIZATION family_app');
  await assertRuntime(db);
  await assert.rejects(migrate(client));
  for (const sql of ['ALTER TABLE users ADD COLUMN bad int','CREATE TABLE public.bad(id int)',
    'UPDATE family_schema SET version=4','SET ROLE family_migrate','TRUNCATE point_events'])
    await assert.rejects(db.exec(sql),{code:'42501'});
  await db.exec("INSERT INTO widget_config(widgets) VALUES ('{}'); UPDATE family_shop SET rev=1");
  assert.equal((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n,Number(upgrade));
  assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n,29);
});
test('only Traefik or a local health check reaches production routes',async t=>{
  const app=require('express')();
  require('../dist/lib/httpPolicy').configureHttp(app,'192.0.2.3',true);
  app.use((_req,res)=>res.sendStatus(200));
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await require('node:events').once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  assert.equal((await fetch(base+'/api/health')).status,200);
  assert.equal((await fetch(base+'/api/users',{headers:{'X-Forwarded-For':'192.0.2.3'}})).status,403);
});
