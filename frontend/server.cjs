'use strict';
const fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const root=path.join(__dirname,'out');
const files=new Map();
const types={'.html':'text/html; charset=utf-8','.txt':'text/x-component; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.css':'text/css','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon','.svg':'image/svg+xml','.webp':'image/webp'};
for (const name of fs.readdirSync(root,{recursive:true})){
 const full=path.join(root,name), stat=fs.lstatSync(full);
 if(!stat.isFile()||!types[path.extname(name)]) continue;
 files.set('/'+name,{full,size:stat.size,type:types[path.extname(name)]});
}
for(const key of ['/index.html','/heating.html','/user.html','/sw.js'])if(!files.has(key))throw Error(key);
http.createServer((req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Cache-Control','private, no-store');
 function end(status){res.writeHead(status);res.end();}
 if(!['GET','HEAD'].includes(req.method))return end(405);
 let p;
 try{p=decodeURIComponent(req.url.split('?')[0]);}catch{return end(400);}
 const old=/^\/user\/([a-zA-Z0-9_-]{1,80})\/?$/.exec(p);
 if(old){res.setHeader('Location','/user?id='+old[1]);return end(302);}
 if(p==='/') p='/index.html';
 const file=files.get(p)||files.get(p.replace(/\/$/,'')+'.html');
 if(!file)return end(404);
 if(p.startsWith('/_next/static/'))res.setHeader('Cache-Control','public, max-age=31536000, immutable');
 res.writeHead(200,{'Content-Type':file.type,'Content-Length':file.size});
 if(req.method==='HEAD')return res.end();
 fs.createReadStream(file.full).on('error',()=>res.destroy()).pipe(res);
}).listen(Number(process.env.PORT||3000),process.env.BIND_ADDRESS||'0.0.0.0');
