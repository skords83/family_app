#!/bin/bash
# Container smoke test for the static frontend image. CI only, fully isolated:
# no network for the inspected container, read-only, no volumes, no backend.
#   scripts/ci/smoke-frontend.sh <image> <commit40> <app-version>
set -euo pipefail
[[ $# == 3 ]] || { sed -n 2,4p "$0"; exit 2; }
image=$1; rev=$2; version=$3; short=${rev:0:7}
cid=''
cleanup(){ [[ -n $cid ]] && docker rm -f "$cid" >/dev/null 2>&1; true; }
trap cleanup EXIT

# 1. Image configuration
docker image inspect "$image" --format '{{json .}}' | python3 -I -c '
import json,sys
i=json.load(sys.stdin);c=i["Config"];L=c["Labels"];rev,version=sys.argv[1:]
def check(ok,what):
  if not ok: raise SystemExit("FAIL "+what)
check(i["Architecture"]=="amd64" and i["Os"]=="linux","platform linux/amd64")
check(c["User"]=="1001:1001","non-root user 1001:1001")
check(c["Cmd"]==["/usr/local/bin/node","server.cjs"],"command")
check((c.get("Healthcheck") or {}).get("Test",[None])[0]=="CMD","healthcheck")
check(L["org.opencontainers.image.revision"]==rev and L["org.opencontainers.image.version"]==version,"labels")
check(not any(k.startswith(("NEXT_PUBLIC_API","BACKEND","DATABASE","JWT")) for k in (e.split("=")[0] for e in c["Env"])),"no runtime secrets in env")
print("PASS Image-Konfiguration: amd64, 1001:1001, Labels, Healthcheck")
' "$rev" "$version"

# 2. Isolated start; health comes from the image HEALTHCHECK (same command as compose)
cid=$(docker run -d --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --memory 256m --pids-limit 64 --health-interval 2s --health-start-period 2s "$image")
[[ $(docker inspect "$cid" --format '{{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{len .Mounts}} {{.Config.User}}') == 'none true 0 1001:1001' ]]
for i in $(seq 1 30); do
  s=$(docker inspect "$cid" --format '{{.State.Health.Status}}')
  [[ $s == healthy ]] && break
  [[ $i == 30 ]] && { docker logs "$cid"; echo "FAIL Healthcheck ($s)"; exit 1; }
  sleep 1
done
echo 'PASS Healthcheck healthy'

# 3. Routes, child profiles, heating bundle, service worker, API boundary, version
docker exec -i -e REV="$rev" -e SHORT="$short" -e VERSION="$version" "$cid" /usr/local/bin/node - <<'JS'
const a=require('node:assert/strict');
const base='http://127.0.0.1:3000';
async function get(path,code=200,method='GET'){
 const r=await fetch(base+path,{method,redirect:'manual',signal:AbortSignal.timeout(3000)});
 a.equal(r.status,code,method+' '+path);
 return r;
}
const text=async(p,c)=>(await get(p,c)).text();
(async()=>{
 a.equal(process.getuid(),1001);
 a.throws(()=>require('node:fs').writeFileSync('/app/probe','x'));
 for(const p of ['/','/login','/admin','/user?id=probe','/heating','/calendar','/meals','/weather'])a.match(await text(p),/<html/i,p);
 console.log('PASS statische Seiten');
 for(const id of ['probe','kind_1','A-b_9']){
  a.equal((await get('/user/'+id,302)).headers.get('location'),'/user?id='+id);
  a.equal((await get('/user/'+id+'/',302)).headers.get('location'),'/user?id='+id);
 }
 await get('/user/../etc/passwd',404);
 console.log('PASS Profil-Weiterleitungen');
 const user=await text('/user?id=probe');
 const userJs=[...user.matchAll(/src="(\/_next\/static\/chunks\/[^"]+\.js)"/g)].map(m=>m[1]);
 let uj='';for(const p of userJs)uj+=await text(p);
 for(const k of ['Jetzt erledigen','Noch nachholen','Kommt sp\\xe4ter','Geschafft','Zeit vorbei','nfc_unlocked_for'])a.ok(uj.includes(k),k);
 console.log('PASS Kinderprofil mit Aufgabenpriorisierung');
 const heating=await text('/heating');
 const hp=heating.match(/src="(\/_next\/static\/chunks\/app\/heating\/page-[a-z0-9]+\.js)"/)[1];
 const hj=await text(hp);
 for(const k of ['setTarget','setVacation','cancelVacation','Elternfreigabe'])a.ok(hj.includes(k),k);
 console.log('PASS Heizungsmodul inkl. Ferienmodus und Elternfreigabe im Bundle');
 const sw=await get('/sw.js');a.match(sw.headers.get('content-type'),/javascript/);
 const swt=await sw.text();
 for(const r of ['heating','smarthome','donetick'])a.ok(swt.includes('/\\/api\\/'+r+'(?:\\/|\\?|$)/,new e.NetworkOnly'),'sw '+r+' NetworkOnly');
 a.equal(sw.headers.get('cache-control'),'private, no-store');
 a.equal((await get(hp)).headers.get('cache-control'),'public, max-age=31536000, immutable');
 console.log('PASS Service Worker (no-store, API NetworkOnly) und immutable Chunks');
 const admin=await text('/admin');
 const js=[...admin.matchAll(/src="(\/_next\/static\/chunks\/[^"]+\.js)"/g)].map(m=>m[1]);
 let found=false;
 for(const p of js){const t=await text(p);if(t.includes(process.env.SHORT)&&t.includes(process.env.VERSION)){found=true;break}}
 a.ok(found,'Versionsanzeige im Elternbereich');
 console.log('PASS Versionsanzeige '+process.env.VERSION+' / '+process.env.SHORT);
 await get('/api/heating/control',404);
 await get('/api/users',404);
 await get('/server.cjs',404);
 for(const m of ['POST','PUT','PATCH','DELETE'])await get('/api/users',405,m);
 console.log('PASS API-Abgrenzung: Frontend liefert keine /api und nimmt keine Schreibzugriffe an');
})().catch(e=>{console.error('FAIL',e.message);process.exitCode=1});
JS
echo "PASS Frontend-Smoke $image"
