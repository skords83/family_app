#!/bin/bash
# Security scan of the built images with Trivy (pinned by digest, run as a container).
#   scripts/ci/scan-images.sh <frontend-image> <backend-image> <outdir>
#
# The runtime images are FROM scratch and carry no apk database, so the scan has three parts:
#   1. image scan of both images: vulnerabilities (backend node_modules) and secrets
#   2. base image scan, restricted to the OS packages actually copied into the runtime
#      (musl, libstdc++, libgcc, libatomic, ca-certificates)
#   3. lockfile scan (frontend bundle inputs, backend runtime lock)
# Gate: fail on any secret, and on HIGH/CRITICAL findings with an available fix in
# shipped components. Everything else is reported for review in summary.md.
set -euo pipefail
[[ $# == 3 ]] || { sed -n 2,3p "$0"; exit 2; }
frontend=$1; backend=$2; out=$3
repo=$(cd "$(dirname "$0")/../.." && pwd)
trivy_image=docker.io/aquasec/trivy@sha256:2549d88efbca87517ad102cbd43e741624b5ecd04cb86fa17798774f5a80844c
base=docker.io/library/node:24.24.0-alpine3.25@sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70
mkdir -p "$out/tars" "$out/cache" "$out/lock/frontend" "$out/lock/backend"
docker pull -q "$base" >/dev/null
docker save "$frontend" -o "$out/tars/frontend.tar"
docker save "$backend" -o "$out/tars/backend.tar"
docker save "$base" -o "$out/tars/base.tar"
cp "$repo/frontend/package.json" "$repo/frontend/package-lock.json" "$out/lock/frontend/"
cp "$repo/backend/runtime/package.json" "$repo/backend/runtime/package-lock.json" "$out/lock/backend/"
trivy(){ docker run --rm --cap-drop ALL --security-opt no-new-privileges:true -u "$(id -u):$(id -g)" \
  -e HOME=/work/cache -v "$out:/work" "$trivy_image" --cache-dir /work/cache "$@"; }
trivy --version | tee "$out/trivy-version.txt"
for n in frontend backend; do
  trivy image --input /work/tars/$n.tar --scanners vuln,secret --list-all-pkgs --format json --output /work/$n-image.json
  trivy image --input /work/tars/$n.tar --format cyclonedx --output /work/$n-sbom.cdx.json
done
trivy image --input /work/tars/base.tar --scanners vuln --list-all-pkgs --format json --output /work/base-image.json
trivy fs --skip-db-update --scanners vuln --list-all-pkgs --format json --output /work/frontend-lock.json /work/lock/frontend
trivy fs --skip-db-update --scanners vuln --list-all-pkgs --format json --output /work/backend-lock.json /work/lock/backend
rm -rf "$out/tars" "$out/cache"

python3 -I - "$out" <<'PY'
import json,sys,collections,pathlib
out=pathlib.Path(sys.argv[1])
shipped_os={'musl','libstdc++','libgcc','libatomic','ca-certificates-bundle','ca-certificates'}
def results(name):
  return json.load(open(out/(name+'.json'))).get('Results') or []
rows=[];secrets=[];inventory={}
def take(report,where,filter_os=False,shipped=True):
  pk=set()
  for r in results(report):
    for p in r.get('Packages') or []:
      if filter_os and (r.get('Class')!='os-pkgs' or p['Name'] not in shipped_os): continue
      pk.add((p['Name'],p.get('Version','')))
    for v in r.get('Vulnerabilities') or []:
      os_pkg=r.get('Class')=='os-pkgs'
      if filter_os and os_pkg and v['PkgName'] not in shipped_os: continue
      if filter_os and not os_pkg: continue
      rows.append(dict(where=where,id=v['VulnerabilityID'],sev=v['Severity'],pkg=v['PkgName'],
        installed=v['InstalledVersion'],fixed=v.get('FixedVersion',''),title=(v.get('Title') or '')[:90],shipped=shipped))
    for s in r.get('Secrets') or []:
      secrets.append(f"{where}: {r.get('Target')} {s.get('RuleID')} {s.get('Title')}")
  inventory[where]=len(pk)
take('frontend-image','frontend image')
take('backend-image','backend image')
take('base-image','runtime libs (node base, copied)',filter_os=True)
take('frontend-lock','frontend lockfile (bundled, build-time)',shipped=False)
take('backend-lock','backend runtime lockfile')
blocking=[r for r in rows if r['shipped'] and r['sev'] in ('HIGH','CRITICAL') and r['fixed']]
md=['# Sicherheitsprüfung','',(out/'trivy-version.txt').read_text().splitlines()[0],'',
    '| Quelle | erkannte Pakete |','|---|---|']+[f'| {k} | {v} |' for k,v in inventory.items()]
md+=['',f'Geheimnisse: {len(secrets)}']+[f'- {s}' for s in secrets]
c=collections.Counter((r['where'],r['sev']) for r in rows)
md+=['','| Quelle | Schwere | Anzahl |','|---|---|---|']+[f'| {w} | {s} | {n} |' for (w,s),n in sorted(c.items())]
md+=['','| Quelle | ID | Schwere | Paket | installiert | behoben in | Titel |','|---|---|---|---|---|---|---|']
seen=set()
for r in sorted(rows,key=lambda r:(r['where'],['CRITICAL','HIGH','MEDIUM','LOW','UNKNOWN'].index(r['sev']),r['id'])):
  k=(r['where'],r['id'],r['pkg'],r['installed'])
  if k in seen: continue
  seen.add(k)
  md.append(f"| {r['where']} | {r['id']} | {r['sev']} | {r['pkg']} | {r['installed']} | {r['fixed'] or '-'} | {r['title']} |")
md+=['',f'Blockierend (HIGH/CRITICAL mit Fix in ausgelieferten Komponenten): {len(blocking)}']
(out/'summary.md').write_text('\n'.join(md)+'\n')
print('\n'.join(md))
if secrets or blocking: raise SystemExit('FAIL Sicherheitsprüfung')
print('PASS Sicherheitsprüfung')
PY
