import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const base=process.env.BASE_URL||'http://127.0.0.1:3100';
const catalog=JSON.parse(await readFile(new URL('../../backend/src/lib/catalog.json',import.meta.url),'utf8'));
const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
const users=[{id:'a',name:'Alex',role:'child',avatar:'🐻',color:'#b69a60',points:18},{id:'b',name:'Robin',role:'child',avatar:'🐱',color:'#799e96',points:50}];
const accounts=users.map(u=>({id:u.id,name:u.name,free:u.points,balance:u.points,reserved:0,converted:0}));
const days=Array.from({length:28},(_,i)=>'2026-12-'+String(i+1).padStart(2,'0'));
const report={today:days.at(-1),days,children:users.map(u=>({id:u.id,name:u.name,days:days.map((day,i)=>({day,history:i===24?['Zähneputzen']:[],bonus:i===26?1:0,observed:i===26?{total:4,done:3,pending:1,excused:1,ratio:75,reliable:true,live:false,details:[{title:'Üben',status:'pending'}],extra:[],last:day+'T23:59:00Z'}:null}))}))};
const errors=[];
try {
 for(const [width,height,scheme] of [[1280,720,'light'],[1280,720,'dark'],[390,844,'light']]){
  const context=await browser.newContext({viewport:{width,height},colorScheme:scheme,serviceWorkers:'block'});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  let wishes=[],requests=[];
  await page.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url()),p=u.pathname;
    if(u.origin!==new URL(base).origin)return route.abort();
    if(!p.startsWith('/api/'))return route.continue();
    if(p==='/api/health')return route.fulfill({status:200});
    if(p==='/api/events')return route.fulfill({status:204});
    if(p==='/api/tasks/verify-parent-pin')return route.fulfill({json:{valid:true,token:'mock-parent'}});
    if(req.method()!=='GET'){
      if(p.endsWith('/lock'))return route.fulfill({status:204});
      if(p==='/api/donetick/shop/child'||p==='/api/donetick/shop/parent'){
        const b=req.postDataJSON();requests.push(b);
        if(b.action==='personalGoalPropose'){
          assert.equal(b.grant,'mock-a');assert.equal(b.detail,'3D-Druck');
          wishes=[{id:'personal-goal',group:'individual',owner:'a',title:b.detail,price:0,stage:'proposed',icon:b.icon,key:'goal',paid:0,detail:''}];
        }
        else if(b.action==='personalGoalCreate'){
          assert.equal(req.headers().authorization,'Bearer mock-parent');assert.equal(b.user,'b');
          wishes.push({id:'personal-goal',group:'individual',owner:'b',title:b.detail,price:b.price,stage:'open',icon:b.icon,key:'goal-b',paid:0,detail:''});
        }else throw Error('unexpected write '+b.action);
        return route.fulfill({status:204});
      }
      throw Error('unexpected request '+req.method()+' '+p);
    }
    if(p==='/api/users')return route.fulfill({json:users});
    if(p==='/api/users/nfc-uids')return route.fulfill({json:[]});
    if(p.startsWith('/api/users/'))return route.fulfill({json:users.find(v=>v.id===p.split('/').at(-1))??{}});
    if(p==='/api/donetick/pilot/board')return route.fulfill({json:{enabled:true,configured:true,shop:true,today:days.at(-1),tasks:[]}});
    if(p==='/api/donetick/shop/child')return route.fulfill({json:{me:accounts[0],rev:1,catalog,wishes:wishes.filter(w=>w.owner==='a'),grant:'mock-a',ttl:30000}});
    if(p==='/api/donetick/shop/parent')return route.fulfill({json:{accounts,rev:1,catalog,wishes,started:days[0],pending:0}});
    if(p==='/api/donetick/statistics'){
      assert.equal(req.headers().authorization,'Bearer mock-parent');
      return route.fulfill({json:report});
    }
    if(p==='/api/donetick/pilot/daily-parent'||p==='/api/donetick/pilot/daily-child')return route.fulfill({json:{tasks:[],paired:true}});
    if(p==='/api/donetick/pilot/absences')return route.fulfill({json:{periods:[],children:users,today:days.at(-1)}});
    if(p==='/api/donetick/shop/bonus/parent')return route.fulfill({json:{items:[]}});
    if(p==='/api/donetick/shop/practice/parent')return route.fulfill({json:{people:[]}});
    if(p.includes('/practice/child')||p.includes('/bonus/child'))return route.fulfill({status:403,json:{}});
    if(p==='/api/widgets/calendar')return route.fulfill({json:{events:[]}});
    return route.fulfill({json:[]});
  });
  const overflow=async()=>await page.locator('main').first().evaluate(e=>e.scrollWidth-e.clientWidth);
  await page.goto(base+'/user?id=a');
  await page.getByRole('button',{name:'Eigenen Wunsch vorschlagen'}).click();
  const dialog=page.getByRole('dialog',{name:'Was wünschst du dir?'});
  await dialog.waitFor();
  assert.ok(await dialog.evaluate(e=>e.scrollWidth-e.clientWidth<=2));
  assert.ok(await overflow()<=2);
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:process.env.SCREENSHOT_DIR+'/want-'+width+'-'+scheme+'.png'});
  await dialog.getByRole('button',{name:'3D-Druck'}).click();
  await dialog.getByRole('button',{name:'Wunsch vorschlagen',exact:true}).click();
  await page.getByText('Deine Eltern prüfen deinen Wunsch.').waitFor();
  assert.equal(requests.length,1);
  await page.goto(base+'/admin');
  for(const d of '1234')await page.getByRole('button',{name:d,exact:true}).click();
  await page.getByRole('button',{name:'Belohnungen',exact:true}).click();
  const goals=page.getByRole('region',{name:'Persönliche Sparziele'});
  await goals.waitFor();
  await goals.getByText('+ Sparziel anlegen',{exact:true}).click();
  await goals.getByRole('textbox',{name:'Wunsch',exact:true}).fill('Ein großer Drache');
  await goals.getByRole('spinbutton',{name:'Punkte',exact:true}).fill('40');
  await goals.getByRole('button',{name:'Sparziel anlegen',exact:true}).click();
  await goals.getByText('Ein großer Drache',{exact:true}).waitFor();
  assert.ok(await overflow()<=2);
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:process.env.SCREENSHOT_DIR+'/parent-goals-'+width+'-'+scheme+'.png'});
  await page.getByRole('button',{name:'Statistik',exact:true}).click();
  await page.getByRole('region',{name:'Aufgabenstatistik'}).waitFor();
  await page.getByRole('button',{name:/Alex 27.12.: 75 Prozent/}).click();
  await page.getByRole('article',{name:'Tagesdetails'}).waitFor();
  await page.getByRole('button',{name:'28 Tage'}).click();
  assert.ok(await overflow()<=2);
  if(process.env.SCREENSHOT_DIR)await page.screenshot({path:process.env.SCREENSHOT_DIR+'/statistics-'+width+'-'+scheme+'.png'});
  assert.equal(requests.length,2);
  console.log('PASS',width,height,scheme);
  await context.close();
 }
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
