// Fixed workspace subset. Never resolve version ranges, run lifecycle hooks or invoke npm.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const read = f => JSON.parse(fs.readFileSync(f,'utf8'));
const packageName = key => key.split('node_modules/').pop();
function inputs(root) {
  const lock=read(path.join(root,'package-lock.json')).packages;
  const runtime=read(path.join(root,'backend/runtime/package-lock.json')).packages;
  const keys=read(path.join(root,'backend/rc4/modules.json'));
  assert.equal(new Set(keys).size,164);
  assert.equal(keys.length,164);
  for(const [key,p] of Object.entries(runtime)) {
    if(!p.integrity) continue;
    assert(keys.includes(key) && p.integrity===lock[key].integrity && p.version===lock[key].version);
  }
  return keys.map(key=>{
    assert(/^(?:backend\/)?(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/?)+$/.test(key));
    assert(!key.split('/').some(s=>s==='.'||s==='..'||!s));
    const {resolved,integrity,version,hasInstallScript}=lock[key];
    assert(!hasInstallScript && /^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity));
    assert(/^https:\/\/registry\.npmjs\.org\/[\w@./+-]+\.tgz$/.test(resolved));
    assert(!['tar','glob','minimatch','npm'].includes(packageName(key)));
    return {key,resolved,integrity,version,runtime:!!runtime[key]?.integrity};
  });
}
function extract(entry,bytes,dir) {
  assert.equal('sha512-'+createHash('sha512').update(bytes).digest('base64'),entry.integrity);
  fs.mkdirSync(dir);
  const tar=(...args)=>execFileSync('tar',args,{cwd:dir,input:bytes,maxBuffer:8*1024*1024});
  const names=tar('-tzf','-').toString().trimEnd().split('\n');
  const prefix=names[0].split('/')[0];
  // Some npm archives (diff, rrule) list the directory itself as "package".
  // Only accept that bare name for a directory, never for a regular file.
  const list=tar('-tvzf','-').toString().trimEnd().split('\n');
  assert(prefix && prefix!=='.' && prefix!=='..' && list.length===names.length);
  for(const [i,n] of names.entries()){
    const type=list[i][0];
    assert(!list[i].includes(' link to ') && !list[i].includes(' -> '), 'Rejected archive entry in '+entry.key);
    assert((type==='-' || type==='d') &&
      ((n===prefix || n===prefix+'/') ? type==='d' : n.startsWith(prefix+'/')) &&
      !n.split('/').includes('..') && !n.includes('//'),
      'Rejected archive entry in '+entry.key+' at '+i);
  }
  tar('-xzf','-');
  for(const name of fs.readdirSync(dir,{recursive:true})){
    const st=fs.lstatSync(path.join(dir,name));
    assert(st.isDirectory() || (st.isFile() && st.nlink===1), 'Rejected archive entry in '+entry.key);
  }
  const pkg=path.join(dir,prefix);
  const manifest=read(path.join(pkg,'package.json'));
  assert.equal(manifest.name,packageName(entry.key));
  assert.equal(manifest.version,entry.version);
  assert(!fs.existsSync(path.join(pkg,'node_modules')));
  return pkg;
}
async function install(root,download) {
  const jobs=inputs(root);
  const temp=fs.mkdtempSync('/tmp/family-deps-');
  try {
    let next=0;
    async function worker(){
      while(next<jobs.length){
        const i=next++, job=jobs[i];
        job.src=extract(job,await download(job),path.join(temp,String(i)));
      }
    }
    await Promise.all(Array.from({length:5},worker));
    for (const dir of ['build','runtime']){
      const dest=path.join(root,dir);
      fs.mkdirSync(dest);
      for(const j of jobs){
        if(dir==='runtime'&&!j.runtime)continue;
        fs.cpSync(j.src,path.join(dest,j.key),{recursive:true,errorOnExist:true,force:false});
      }
      const scope=path.join(dest,'node_modules/@family');
      fs.mkdirSync(scope,{recursive:true});
      for(const workspace of ['shared','backend'])fs.symlinkSync('../../'+workspace,path.join(scope,workspace));
    }
  } finally {fs.rmSync(temp,{recursive:true,force:true});}
}
async function download({resolved}) {
  for (let i=0;i<3;i++){
    try {
      const r=await fetch(resolved,{redirect:'error',signal:AbortSignal.timeout(60000)});
      if(!r.ok) throw Error('Registry HTTP '+r.status);
      return Buffer.from(await r.arrayBuffer());
    } catch(e) {if(i===2)throw e;await new Promise(r=>setTimeout(r,1500));}
  }
}
module.exports={inputs,extract,install};
if(require.main===module) install(process.cwd(),download).catch(e=>{console.error(e.message);process.exit(1)});
