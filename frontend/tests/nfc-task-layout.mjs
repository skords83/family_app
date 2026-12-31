// Isolated real React profile + dashboard. All requests are synthetic.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const base = process.env.BASE_URL || 'http://127.0.0.1:3100';
const browser = await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}: {})});
const user = {id:'a',name:'Alex',role:'child',avatar:'🦊',points:0,color:'#987b45'};
const other = {...user,id:'b',name:'Robin'};
const today = '2026-12-31';
const task = (id,title,date=today) => ({id:'dt-'+id,title,date,assigned_to:'a',due_time:'20:00',available_from:null,pending:false,approval:true,completed_at:null,points:0});
const tasks = [task(1,'Hausaufgaben'),task(2,'Geige üben','2026-12-29'),task(3,'Geige üben','2026-12-27')];
const errors = [];
try {
  const context = await browser.newContext({viewport:{width:1280,height:720},timezoneId:'Europe/Berlin',serviceWorkers:'block'});
  const page = await context.newPage();
  let scanned, grant, writes = [];
  await page.clock.install({time:new Date(today+'T14:00:00+01:00')});
  await page.addInitScript(() => {
    Object.defineProperty(crypto,'randomUUID',{value:undefined,configurable:true});
    const connections = new Set();
    window.EventSource = class {
      constructor(){connections.add(this);queueMicrotask(()=>this.onopen?.());}
      close(){connections.delete(this);}
    };
    window.emitScan = user => {
      for (const c of connections) c.onmessage?.({data:JSON.stringify({type:'nfc_scan',data:{user}})});
    };
  });
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if(url.origin!==new URL(base).origin)return route.abort();
    if(!p.startsWith('/api/'))return route.continue();
    if(p==='/api/health')return route.fulfill({status:200});
    if(p.endsWith('/lock'))return route.fulfill({status:204});
    if(p==='/api/donetick/pilot/daily-child') {
      const profile = req.headers()['x-profile'];
      if(profile!==scanned?.id)return route.fulfill({status:403,json:{error:'Bitte die Figur erneut auflegen.'}});
      if(req.method()==='POST'){
        const data=req.postDataJSON();writes.push(data);
        if(data.grant!==grant || data.id!==1)return route.fulfill({status:403});
        tasks[0].pending=true;return route.fulfill({status:204});
      }
      return route.fulfill({json:{today,paired:true,grant,ttl:30000,tasks:tasks.filter(t=>t.assigned_to===profile).map(t=>({id:Number(t.id.slice(3)),title:t.title,date:t.date,due:t.due_time,pending:t.pending,approval:t.approval,available:!t.pending,blocked:false,version:1}))}});
    }
    if(req.method()!=='GET')throw Error('Unexpected write: '+p);
    if(p==='/api/users')return route.fulfill({json:[user,other]});
    if(p.startsWith('/api/users/'))return route.fulfill({json:[user,other].find(c=>c.id===p.split('/').at(-1))??{}});
    if(p==='/api/donetick/pilot/board')return route.fulfill({json:{enabled:true,configured:true,shop:false,today,tasks}});
    if(p==='/api/widgets/calendar')return route.fulfill({json:{events:[]}});
    if(p==='/api/widgets/meals')return route.fulfill({json:{byDate:{}}});
    return route.fulfill({json:{}});
  });
  await page.goto(base+'/');
  await page.getByText('1 nachholen',{exact:false}).waitFor();
  await page.goto(base+'/user?id=a');
  await page.getByRole('heading',{name:'Alex',exact:true}).waitFor();
  const catchup=page.getByRole('region',{name:'Noch nachholen'});
  await catchup.getByText('Geige üben',{exact:true}).waitFor();
  assert.equal(await catchup.getByText('Geige üben',{exact:true}).count(),1);
  await page.getByText('Figur auflegen',{exact:true}).first().waitFor();
  scanned=user;grant='fresh-a';
  await page.evaluate(u=>window.emitScan(u),user);
  const mark=page.getByRole('button',{name:'Hausaufgaben als erledigt markieren'});
  await mark.waitFor();assert.equal(await mark.isEnabled(),true);
  assert.equal(writes.length,0);
  await mark.click();
  await page.getByRole('region',{name:'Geschafft'}).getByText('Hausaufgaben').waitFor();
  assert.equal(writes.length,1);assert.equal(writes[0].grant,'fresh-a');
  scanned=other;grant='fresh-b';
  await page.evaluate(u=>window.emitScan(u),other);
  await page.getByRole('heading',{name:'Robin',exact:true}).waitFor();
  assert.equal(await page.getByText('Geige üben',{exact:true}).count(),0);
  assert.equal(await page.locator('main').evaluate(el=>el.scrollWidth-el.clientWidth)<=2,true);
  assert.deepEqual(errors,[]);
  console.log('PASS 1280×720: one catch-up title, same-profile scan without randomUUID, single confirmed mock write, direct profile switch');
  await context.close();
} finally { await browser.close(); }
