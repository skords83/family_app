// Isolated React browser preview of the actual dashboard components.
// No backend, production data, or deploy. Next Link/router are the only shims.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const frontend = fileURLToPath(new URL('../', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'family-dashboard-preview-'));
const entry = await mkdtemp(join(frontend, '.dashboard-preview-'));
const port = Number(process.env.PREVIEW_PORT || 3100);
const url = 'http://127.0.0.1:' + port;
let server;
try {
  await mkdir(root, { recursive: true });
  await writeFile(join(entry, 'link.tsx'), "import React from 'react'; export default function Link({href,children,...rest}:any){return <a href={href} {...rest}>{children}</a>}");
  await writeFile(join(entry, 'navigation.ts'), "export const usePathname=()=>window.location.pathname;export const useSearchParams=()=>new URLSearchParams(location.search);export const useRouter=()=>({push:(url:string)=>location.assign(url),replace:(url:string)=>location.replace(url),back:()=>history.back()});");
  const routes = ['', 'calendar', 'timetable', 'meals', 'shopping', 'weather', 'heating', 'rewards', 'user', 'members', 'admin', 'login'];
  const imports = routes.map((route,i) => `import Page${i} from '../app/${route ? route+'/' : ''}page';`).join('');
  const map = routes.map((route,i) => JSON.stringify('/'+route)+':Page'+i).join(',');
  await writeFile(join(entry, 'entry.tsx'), "import React from 'react';import {createRoot} from 'react-dom/client';import ChromeGate from '../components/ui/ChromeGate';"+imports+"const Page=({"+map+"} as any)[location.pathname] || Page0;createRoot(document.getElementById('root')!).render(<ChromeGate><Page/></ChromeGate>);");
  await build({ absWorkingDir:frontend, entryPoints:[join(entry,'entry.tsx')], bundle:true, jsx:'automatic', platform:'browser', alias:{'next/link':join(entry,'link.tsx'),'next/navigation':join(entry,'navigation.ts')}, define:{'process.env.NEXT_PUBLIC_API_URL':'""','process.env.NODE_ENV':'"production"'}, outfile:join(root,'bundle.js') });
  execFileSync(join(frontend,'node_modules/.bin/tailwindcss'), ['-c','tailwind.config.ts','-i','app/globals.css','-o',join(root,'style.css'),'--minify'], {cwd:frontend,stdio:'inherit'});
  await writeFile(join(root,'index.html'), '<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.x/dist/tabler-icons.min.css"></head><body style="margin:0;height:100dvh;overflow:hidden;font-family:Arial,sans-serif"><div id="root" style="display:flex;height:100dvh"></div><script src="/bundle.js"></script></body></html>');
  const assets = {'/':['index.html','text/html'], '/style.css':['style.css','text/css'], '/bundle.js':['bundle.js','application/javascript']};
  server=createServer(async (req,res)=>{
    const path = new URL(req.url, url).pathname;
    const asset=routes.some(route => '/'+route === path) ? assets['/'] : assets[path];
    if(!asset){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':asset[1]});res.end(await readFile(join(root,asset[0])));
  });
  await new Promise((ok,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',ok)});
  const status=await new Promise((ok,reject)=>{
    const child=spawn(process.execPath,[join(frontend,process.env.PREVIEW_TEST === 'nfc-task' ? 'tests/nfc-task-layout.mjs' : process.env.PREVIEW_TEST === 'goal-statistics' ? 'tests/goal-statistics-layout.mjs' : process.env.PREVIEW_TEST === 'rewards' ? 'tests/rewards-layout.mjs' : process.env.PREVIEW_TEST === 'app' ? 'tests/app-naturfarben-layout.mjs' : process.env.PREVIEW_TEST === 'heating' ? 'tests/heating-layout.mjs' : 'tests/dashboard-naturfarben-layout.mjs')],{cwd:frontend,stdio:'inherit',env:{...process.env,BASE_URL:url}});
    child.once('error',reject);child.once('exit',ok);
  });
  if(status!==0)process.exitCode=1;
} finally {
  if(server) await new Promise(ok=>server.close(ok));
  await rm(entry,{recursive:true,force:true});await rm(root,{recursive:true,force:true});
}
