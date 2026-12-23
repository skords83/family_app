'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {pgcrypto}=require('@electric-sql/pglite/contrib/pgcrypto');
const {migrate,migrationSQL}=require('../dist/db/migration');
const {controlSchema}=require('../dist/db/controlSchema');
const load=f=>fs.readFileSync(__dirname+'/'+f,'utf8').replaceAll("family_organizer","postgres").replaceAll("'family'","'postgres'");
(async()=>{
 const db=new PGlite({extensions:{pgcrypto}});
 try {
  await db.exec(migrationSQL.replace(controlSchema,''));
  await db.exec("INSERT INTO users(name,role) VALUES ('Test','parent')");
  await db.exec(load('../rc3/bootstrap.sql'));
  await db.exec('SET SESSION AUTHORIZATION family_migrate');
  await migrate({query:(q,args)=>args?db.query(q,args):db.exec(q)});
  await db.exec('SET SESSION AUTHORIZATION postgres');
  const rollback=load('rollback.sql');
  await db.exec("INSERT INTO heating_control(scope) VALUES('test');INSERT INTO heating_commands(command_id,scope,actor,request_key,payload,created_at,expires_at,status) VALUES(gen_random_uuid(),'test',gen_random_uuid(),gen_random_uuid(),'{}',now(),now(),'test')");
  await assert.rejects(db.exec(rollback),/Reconcile command history/);
  await db.exec('ROLLBACK; DELETE FROM heating_commands; DELETE FROM heating_control');
  await db.exec(rollback);
  const x=await db.query("SELECT rolcanlogin FROM pg_roles WHERE rolname IN ('family_app','family_migrate')");
  assert.deepEqual(x.rows,[{rolcanlogin:false},{rolcanlogin:false}]);
  assert.equal((await db.query("SELECT name FROM users")).rows[0].name,'Test');
  console.log('PASS access rollback, command-history stop, retained fixture');
 }finally{await db.close()}
})().catch(e=>{console.error(e.message);process.exit(1)});
