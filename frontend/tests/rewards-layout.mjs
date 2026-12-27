// Isolated browser smoke: synthetic balances and scans, no production requests.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const base = process.env.BASE_URL || 'http://127.0.0.1:3100';
const catalog = JSON.parse(await readFile(new URL('../../backend/src/lib/catalog.json', import.meta.url), 'utf8'));
const browser = await chromium.launch({ headless:true, ...(process.env.CHROMIUM_PATH ? { executablePath:process.env.CHROMIUM_PATH } : {}) });
const children = [
  {id:'a',name:'Alex',role:'child',avatar:'🐻',color:'#b69a60',points:18},
  {id:'b',name:'Robin',role:'child',avatar:'🐱',color:'#799e96',points:50},
];
const parent = {id:'p',name:'Elternteil',role:'parent',avatar:'👩',color:'#9b8ba8',points:0};
const users = [...children,parent];
const errors = [], writes = [];
try {
  for (const [width,height,scheme] of [[1280,720,'light'],[1280,720,'dark'],[390,844,'light']]) {
    const context = await browser.newContext({ viewport:{width,height}, colorScheme:scheme, serviceWorkers:'block' });
    const page = await context.newPage();
    let scanned;
    await page.addInitScript(() => {
      const connections = new Set();
      window.EventSource = class {
        constructor() { connections.add(this); queueMicrotask(() => this.onopen?.()); }
        close() { connections.delete(this); }
      };
      window.emitScan = user => {
        for (const c of connections) c.onmessage?.({data:JSON.stringify({type:'nfc_scan',data:{user}})});
      };
    });
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const req=route.request(), u=new URL(req.url()), p=u.pathname;
      if(u.origin!==new URL(base).origin) return route.abort();
      if(!p.startsWith('/api/')) return route.continue();
      // Cleanup lock requests are intentionally harmless and mocked.
      if(p==='/api/health' && ['GET','HEAD'].includes(req.method()))return route.fulfill({status:200});
      if(req.method()!=='GET') {
        if(p.endsWith('/lock')) return route.fulfill({status:204});
        writes.push(p); return route.fulfill({status:403,json:{}});
      }
      if(p==='/api/users') return route.fulfill({json:users});
      if(p.startsWith('/api/users/')) return route.fulfill({json:users.find(v=>v.id===p.split('/').at(-1))??{}});
      if(p==='/api/donetick/shop/catalog') return route.fulfill({json:{active:true,catalog}});
      if(p==='/api/donetick/pilot/board') return route.fulfill({json:{enabled:true,configured:true,shop:true,today:'2026-12-27',tasks:[]}});
      if(p==='/api/widgets/calendar') return route.fulfill({json:{events:[]}});
      if(p==='/api/donetick/shop/child'){
        const id=req.headers()['x-profile'];
        if(id!==scanned?.id) return route.fulfill({status:403,json:{}});
        const u=children.find(c=>c.id===id);
        const account={id,name:u.name,free:u.points,balance:u.points,reserved:0,converted:0};
        return route.fulfill({json:{me:account, rev:1, catalog, wishes:[{id:'personal-goal',icon:'persoenlich-08',group:'individual',title:id==='a'?'Großer Druck':'Bastelprojekt',price:40,paid:0,stage:'open',key:'goal-'+id,detail:''}],grant:'mock-'+id,ttl:30000}});
      }
      if(p.includes('/daily-child')) return route.fulfill({json:{tasks:[],paired:true}});
      if(p.includes('/practice/child')||p.includes('/bonus/child'))return route.fulfill({status:403,json:{}});
      return route.fulfill({json:{}});
    });
    await page.goto(base+'/rewards');
    await page.getByRole('heading', {name:'Gemeinsame Sparziele'}).waitFor();
    assert.equal(await page.locator('article').count(),catalog.length);
    assert.equal(await page.getByRole('link',{name:'Belohnungen'}).getAttribute('aria-current'),'page');
    const horizontal = await page.locator('main').evaluate(el=>el.scrollWidth-el.clientWidth);
    assert.ok(horizontal<=2, 'catalog overflow '+horizontal);
    if(process.env.SCREENSHOT_DIR) await page.screenshot({path:process.env.SCREENSHOT_DIR+'/rewards-'+width+'-'+scheme+'.png'});
    scanned=children[0];
    await page.evaluate(user=>window.emitScan(user),scanned);
    await page.getByRole('heading',{name:'Alex',exact:true}).waitFor();
    await page.getByText('18 / 40 Punkte').waitFor();
    assert.equal(await page.getByRole('button',{name:'Einlösung anfragen'}).isDisabled(),true);
    scanned=parent;
    await page.evaluate(user=>window.emitScan(user),scanned);
    await page.waitForTimeout(120);
    assert.equal(new URL(page.url()).search,'?id=a');
    scanned=children[1];
    await page.evaluate(user=>window.emitScan(user),scanned);
    await page.getByRole('heading',{name:'Robin',exact:true}).waitFor();
    await page.getByText('40 / 40 Punkte').waitFor();
    assert.equal(await page.getByRole('button',{name:'Einlösung anfragen'}).isEnabled(),true);
    assert.equal(await page.getByText('Großer Druck').count(),0);
    if(process.env.SCREENSHOT_DIR) await page.screenshot({path:process.env.SCREENSHOT_DIR+'/goal-'+width+'-'+scheme+'.png'});
    assert.ok(await page.locator('main').evaluate(el=>el.scrollWidth-el.clientWidth)<=2,'profile overflow');
    console.log('PASS',width,height,scheme,'catalog, personal goal, parent scan, child switch');
    await context.close();
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
} finally { await browser.close(); }
