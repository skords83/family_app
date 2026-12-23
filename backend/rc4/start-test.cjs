// Isolated subprocess: no external services, synthetic credentials, no live database.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const { randomBytes } = require('node:crypto');
async function run(){
  process.env = {
    NODE_ENV:'production', DATABASE_URL:'postgres://family_app@invalid.invalid/test',
    JWT_SECRET: randomBytes(32).toString('hex'), TRUSTED_PROXY_IP:'192.0.2.3',
    CORS_ORIGIN:'https://family.skords.de', HEATING_SOURCE:'loki', FAMILY_TELEMETRY_TOKEN:randomBytes(32).toString('base64url'),
    HEATING_CONTROL_WRITE:'false', HEATING_CONTROL_P0:'true', HEATING_CONTROL_ENABLED:'false',
    PORT:'0', DONETICK_ENABLED:'false'
  };
  require('dotenv').config = ()=>({});
  const localFetch=url=>new Promise((resolve,reject)=>require('node:http').get(url,r=>{r.resume(); resolve({status:r.statusCode})}).on('error',reject));
  global.fetch=async()=>{throw Error('offline')};
  const db=new PGlite({extensions:{pgcrypto}});
  const {migrate}=require('../dist/db/migration');
  const {pool}=require('../dist/db/pool');
  const setup=fs.readFileSync(__dirname+'/../rc3/bootstrap.sql','utf8')
    .replaceAll('family_organizer','postgres').replaceAll("'family'","'postgres'");
  await db.exec(setup);
  await db.exec('SET SESSION AUTHORIZATION family_migrate');
  await migrate({query:(sql,args)=>args?db.query(sql,args):db.exec(sql)});
  await db.exec('RESET SESSION AUTHORIZATION; SET SESSION AUTHORIZATION family_app');
  const errors=[];
  pool.query=async(sql,args)=>{
    try {return await db.query(sql,args)}
    catch(e){errors.push(e.code);throw e}
  };
  pool.connect=async()=>({query:pool.query,release(){}});
  const express=require('express');
  require('../dist/widgets/waste').fetchAndStoreWasteEvents=async()=>{};
  const listen=express.application.listen;
  const server=await new Promise(resolve=>{
    express.application.listen=function(){
      const s=listen.call(this,0,'127.0.0.1',()=>resolve(s));
      return s;
    };
    require('../dist/index');
  });
  const url='http://127.0.0.1:'+server.address().port+'/api/health';
  assert.equal((await localFetch(url)).status,200);
  assert.deepEqual(errors,[]);
  pool.query=async()=>{throw Error('synthetic outage')};
  assert.equal((await localFetch(url)).status,503);
  server.close();
  await db.close();
  console.log('PASS production entrypoint under family_app, local HTTP 200 / DB outage 503');
}
setTimeout(()=>process.exit(2),30000).unref();
run().then(()=>process.exit(0),e=>{console.error(e.message,e.cause?.code);process.exit(1)});
