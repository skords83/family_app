// Browser check with mock APIs. All external traffic and API writes are blocked.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const base = process.env.BASE_URL || 'http://127.0.0.1:3100';
const browser = await chromium.launch({headless:true, ...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {})});
const users = [
  {id:'p1',name:'Eltern 1',role:'parent',avatar:'👩',color:'#9b8ba8',points:0},
  {id:'p2',name:'Eltern 2',role:'parent',avatar:'👨',color:'#789b88',points:0},
  ...['Mia','Ben','Lea','Tom'].map((name,i)=>({id:'c'+i,name,role:'child',avatar:'🐻',color:['#B69A60','#BA8C96','#799E96','#9B89B2'][i],points:0})),
];
const now='2026-12-27T13:00:00+01:00';
const events=[{id:'e1',title:'Familienausflug',allDay:false,start:'2026-12-27T15:00:00+01:00',end:'2026-12-27T17:00:00+01:00',calendarName:'Familie',color:'#799e96'}];
const meals={byDate:{'2026-12-27':{Dinner:[{id:'m1',date:'2026-12-27',slot:'Dinner',recipeName:'Gemüseauflauf',imageUrl:null}]}}};
const weather={fetched_at:now,data:{temperature:9,apparentTemperature:5,precipitationProbability:95,weathercode:61,windspeed:17,hourly:Array.from({length:12},(_,i)=>({time:`2026-12-27T${String(i+10).padStart(2,'0')}:00`,temperature:9,apparentTemperature:5,precipitationProbability:50,weathercode:61})),daily:Array.from({length:7},(_,i)=>({date:new Date(Date.parse('2026-12-27T12:00Z')+i*86400000).toISOString().slice(0,10),temperatureMin:6,temperatureMax:9,precipitationProbabilityMax:95,windspeedMax:17,weathercode:61,sunrise:'2026-12-27T08:36:00',sunset:'2026-12-27T16:05:00'}))}};
const board={enabled:true,configured:true,shop:true,today:'2026-12-27',tasks:[{id:'t1',title:'Zimmer aufräumen',assigned_to:'c0',date:'2026-12-27',approval:true,pending:true,completed_at:null,points:10}]};
const routes=[['/calendar','Kalender'],['/timetable','Stundenpläne'],['/meals','Essensplan'],['/shopping','Einkaufsliste'],['/weather','Wetter'],['/heating','Heizung & Klima'],['/members','Familienmitglieder'],['/user?id=p1','Eltern 1'],['/user?id=c0','Mia']];
const errors=[], writes=[];
try {
 for(const scheme of ['light','dark']){
  const context=await browser.newContext({viewport:{width:1280,height:720},colorScheme:scheme,timezoneId:'Europe/Berlin',serviceWorkers:'block'});
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  await page.clock.setFixedTime(new Date(now));
  await page.route('**/*',route=>{
   const req=route.request(),u=new URL(req.url()),p=u.pathname;
   if(p.startsWith('/api/')){
    if(req.method()!=='GET'){writes.push(p);return route.fulfill({status:403,json:{}});}
    if(p==='/api/users')return route.fulfill({json:users});
    if(p.startsWith('/api/users/'))return route.fulfill({json:users.find(v=>v.id===p.split('/').at(-1))??{}});
    if(p==='/api/widgets/calendar')return route.fulfill({json:{events,fetched_at:now}});
    if(p==='/api/widgets/meals/groceries')return route.fulfill({json:{items:[{id:'g1',name:'Äpfel',amount:3,unit:null,isDone:false,version:1}]}});
    if(p==='/api/widgets/meals')return route.fulfill({json:meals});
    if(p==='/api/widgets/weather')return route.fulfill({json:weather});
    if(p==='/api/donetick/pilot/board')return route.fulfill({json:board});
    if(p==='/api/smarthome/v1/heating')return route.fulfill({json:{source:'loki',serverAt:now,sentAt:now,states:[]}});
    if(p==='/api/events')return route.fulfill({status:204,body:''});
    if(p.includes('/daily-child'))return route.fulfill({status:204,body:''});
    return route.fulfill({json:{}});
   }
   return u.origin===new URL(base).origin ? route.continue() : route.abort();
  });
  for(const [path,title] of routes){
   await page.goto(base+path,{waitUntil:'domcontentloaded'});
   await page.getByRole('heading',{name:title,exact:true}).first().waitFor({timeout:15000});
   const nav=page.getByRole('navigation',{name:'Hauptnavigation'});
   await nav.getByRole('link',{name:'Eltern 1 · Profil'}).waitFor();
   await nav.getByRole('link',{name:'Eltern 2 · Profil'}).waitFor();
   if(!path.startsWith('/user'))await page.locator('.family-header-users button').nth(3).waitFor();
   const style=await page.evaluate(()=>({body:getComputedStyle(document.body).backgroundColor,nav:getComputedStyle(document.querySelector('nav')).backgroundColor,overflow:document.querySelector('main').scrollWidth-document.querySelector('main').clientWidth,parents:document.querySelectorAll('.family-header-users button').length}));
   assert.equal(style.body,scheme==='light'?'rgb(240, 237, 230)':'rgb(43, 48, 41)');
   assert.equal(style.nav,'rgb(57, 61, 54)');
   assert.ok(style.overflow<=2, path+' horizontal overflow '+style.overflow);
   if(!path.startsWith('/user'))assert.equal(style.parents,4);
   if(path==='/user?id=p1'){
    await page.getByText('Familienausflug').waitFor();
    await page.getByRole('link',{name:'1 offene Bestätigung'}).waitFor();
    assert.equal(await page.getByRole('link',{name:'1 offene Bestätigung'}).getAttribute('href'),'/admin');
   }
   if(process.env.SCREENSHOT_DIR)await page.screenshot({path:process.env.SCREENSHOT_DIR+'/'+scheme+'-'+path.replace(/[^a-z0-9]/gi,'-')+'.png'});
   console.log(scheme,path,style);
  }
  await context.close();
 }
 assert.deepEqual(errors,[]);
 assert.deepEqual(writes,[]);
 console.log('App theme browser checks OK');
}finally{await browser.close();}
