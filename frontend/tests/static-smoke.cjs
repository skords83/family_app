// Browser-Smoke gegen den statischen Export (synthetische API, kein Backend).
// Aufruf: npm run build && BIND_ADDRESS=127.0.0.1 PORT=31637 npm start  (Terminal 1, in frontend/)
//         EXPECT_COMMIT=abc1234 EXPECT_VERSION=rc5-ux-1 CHROMIUM=/usr/bin/chromium node tests/static-smoke.cjs  (Terminal 2)
'use strict';
const {chromium}=require(process.env.PLAYWRIGHT||'playwright'),assert=require('node:assert/strict');
const host=process.env.HOST||'http://127.0.0.1:31637';
const COMMIT=process.env.EXPECT_COMMIT, VERSION=process.env.EXPECT_VERSION;
if(!COMMIT||!VERSION){console.error('EXPECT_COMMIT (7 Zeichen) und EXPECT_VERSION setzen');process.exit(2);}
(async()=>{
const browser=await chromium.launch({executablePath:process.env.CHROMIUM,headless:true});
try{
const ctx=await browser.newContext({serviceWorkers:'allow'});
const page=await ctx.newPage(), errors=[], writes=[];
page.setDefaultTimeout(8000);
page.on('pageerror',e=>errors.push(e.message));
const user={name:'Profiltest',id:'test01',role:'child',color:'#abcabc',avatar:'X',points:2};
await ctx.route('**/*',r=>{
 const req=r.request(),u=new URL(req.url()),p=u.pathname,m=req.method();
 if(u.origin!==host)return r.abort();
 if(!p.startsWith('/api/'))return r.continue();
 // Einzige erlaubte Nicht-GET-Anfrage: synthetische Eltern-PIN, lokal beantwortet.
 if(p==='/api/tasks/verify-parent-pin'&&m==='POST')return r.fulfill({json:{valid:true,token:'smoke'}});
 if(!['GET','HEAD'].includes(m))writes.push(m+' '+p);
 const now=new Date().toISOString();
 const json=({'/api/users/test01':user,'/api/users':[user],
  '/api/donetick/shop/catalog':{active:true,catalog:[{id:'persoenlich-08',title:'Größeren 3D-Druck aussuchen',price:40,group:'persoenlich'}]},
  '/api/smarthome/v1/heating':{serverAt:now,sentAt:now,source:'loki',states:[]},
  '/api/heating/control':{receivedAt:now,serverAt:now,approval:null,blocked:'disabled',latest:null,snapshot:{sentAt:now,revision:0,devices:[],plan:null,active:false}}})[p]||[];
 return r.fulfill({json});
});
// 1. Heizung: Ferienmodus sichtbar, Steuerung gesperrt
await page.goto(host+'/heating');
await page.getByText('Ferien zu Hause',{exact:true}).waitFor();
assert.equal(await page.getByText('Ferien planen').count(),0);
console.log('PASS Heizung gesperrt, Ferienmodus sichtbar');
// 2. Alte Profil-URL, NFC-Freigabe wird verbraucht
await page.evaluate(()=>sessionStorage.setItem('nfc_unlocked_for','test01'));
await page.goto(host+'/user/test01');
await page.waitForFunction(()=>document.body.innerText.includes('Profiltest'));
assert.equal(new URL(page.url()).search,'?id=test01');
assert.equal(await page.evaluate(()=>sessionStorage.getItem('nfc_unlocked_for')),null);
console.log('PASS Profil-Weiterleitung und NFC-Freigabe',page.url());
// 3. Navigation
await page.locator('a[href="/heating"]').first().click();
await page.getByText('Ferien zu Hause',{exact:true}).waitFor();
console.log('PASS Navigation');
await page.getByRole('link',{name:'Belohnungen'}).click();
await page.getByText('Größeren 3D-Druck aussuchen',{exact:true}).waitFor();
assert.equal(await page.getByRole('button',{name:'Einlösung anfragen'}).count(),0);
console.log('PASS Belohnungsübersicht ohne Schreibaktionen');
// 4. Service Worker
await page.goto(host+'/');
const sw=await page.evaluate(async()=>{const r=await Promise.race([navigator.serviceWorker.ready,new Promise(x=>setTimeout(()=>x(null),8000))]);return r&&r.active?r.active.scriptURL:null});
assert.equal(sw,host+'/sw.js');
console.log('PASS Service Worker aktiv',sw);
// 5. Versionsanzeige im Elternbereich
await page.goto(host+'/admin');
for(const d of '1234')await page.getByRole('button',{name:d,exact:true}).click();
await page.getByText('System',{exact:true}).first().click();
const info=await page.locator('[aria-label="Versionsinformationen"]').innerText();
assert.ok(info.includes('Commit '+COMMIT),info);
assert.ok(info.includes(VERSION),info);
assert.match(info,/Build \S+/);
console.log('PASS Versionsanzeige:',info);
assert.deepEqual(writes,[],'schreibende API-Aufrufe');
assert.deepEqual(errors,[]);
console.log('PASS keine schreibenden API-Aufrufe, keine Seitenfehler');
}finally{await browser.close()}
})().catch(e=>{console.error('FAIL',e.message);process.exitCode=1});
