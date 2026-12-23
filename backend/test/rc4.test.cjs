const {test} = require('node:test');
const assert = require('node:assert/strict');
const {validateHeatingMode} = require('../dist/lib/heatingPolicy');
const policy = {HEATING_SOURCE:'loki', FAMILY_TELEMETRY_TOKEN:'a'.repeat(43), FAMILY_HEATING_CONTROL_TOKEN:'b'.repeat(43)};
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
