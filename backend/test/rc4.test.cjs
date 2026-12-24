const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const policyModule = require('../dist/lib/heatingPolicy');
const {validateHeatingMode} = policyModule;
const policy = {HEATING_SOURCE:'loki', FAMILY_TELEMETRY_TOKEN:'a'.repeat(43), FAMILY_HEATING_CONTROL_TOKEN:'b'.repeat(43),
  HEATING_RELEASE_FILE:'/run/family/heating-mode'};
test('RC4 validates every switch combination without touching a gateway',()=>{
  let count=0;
  for(const enabled of ['false','true',undefined,'1'])
    for(const observe of ['false','true',undefined,'0'])
      for(const write of ['false','true',undefined,'yes'])
        for(const release of ['approved','disabled',undefined,'true']){
          const config={...policy,HEATING_CONTROL_ENABLED:enabled,HEATING_CONTROL_P0:observe,
            HEATING_CONTROL_WRITE:write,HEATING_CONTROL_RELEASE:release};
          const mode=[enabled,observe,write].join('/');
          if ((['false/true/false','true/true/false','true/false/false'].includes(mode)
                && [undefined,'disabled'].includes(release)) ||
              (mode==='true/false/true' && release==='approved')) {
            validateHeatingMode(config); count++;
          } else assert.throws(()=>validateHeatingMode(config));
        }
  assert.equal(count,7);
});
test('RC4 rejects shared credentials, invalid tokens and wrong source',()=>{
  for (const change of [{FAMILY_HEATING_CONTROL_TOKEN:policy.FAMILY_TELEMETRY_TOKEN},
    {FAMILY_HEATING_CONTROL_TOKEN:'short'},{FAMILY_TELEMETRY_TOKEN:''},{HEATING_SOURCE:'other'}])
    assert.throws(()=>validateHeatingMode({...policy,...change,HEATING_CONTROL_ENABLED:'true',
        HEATING_CONTROL_P0:'false',HEATING_CONTROL_WRITE:'true',HEATING_CONTROL_RELEASE:'approved'}));
});

test('An approved release needs the path of the operator file',()=>{
  const approved={...policy,HEATING_CONTROL_ENABLED:'true',HEATING_CONTROL_P0:'false',
    HEATING_CONTROL_WRITE:'true',HEATING_CONTROL_RELEASE:'approved'};
  validateHeatingMode(approved);
  for (const HEATING_RELEASE_FILE of [undefined,'','heating-mode'])
    assert.throws(()=>validateHeatingMode({...approved,HEATING_RELEASE_FILE}));
});
test('Writing needs all flags and the operator file saying "released"',(t)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'release-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'heating-mode');
  const saved={...process.env};
  t.after(()=>{for(const k of Object.keys(process.env)) if(!(k in saved)) delete process.env[k]; Object.assign(process.env,saved);});
  let now=Date.parse('2027-01-11T08:00:00.000Z');
  t.mock.method(Date,'now',()=>now);
  Object.assign(process.env,{HEATING_CONTROL_P0:'false',HEATING_CONTROL_WRITE:'true',HEATING_CONTROL_RELEASE:'approved',HEATING_RELEASE_FILE:file});
  const step=()=>{now+=2500; return policyModule.writing();};
  assert.equal(step(),false,'missing file');
  fs.writeFileSync(file,'released\n');
  assert.equal(step(),true);
  fs.writeFileSync(file,'locked\n');
  assert.equal(step(),false,'lock takes effect without a restart');
  fs.writeFileSync(file,'released\n');
  assert.equal(step(),true);
  for (const [k,v] of [['HEATING_CONTROL_RELEASE','disabled'],['HEATING_CONTROL_WRITE','false'],['HEATING_CONTROL_P0','true'],['HEATING_RELEASE_FILE','relative']]){
    const old=process.env[k]; process.env[k]=v;
    assert.equal(step(),false,k+'='+v);
    process.env[k]=old;
  }
  fs.writeFileSync(file,'Released');
  assert.equal(step(),false,'exact content only');
  fs.rmSync(file); fs.mkdirSync(file);
  assert.equal(step(),false,'unreadable means locked');
});
