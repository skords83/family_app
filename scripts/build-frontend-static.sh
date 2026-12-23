#!/bin/bash
# Erzeugt das statische Frontend-Bereitstellungspaket aus einem versionierten Commit.
# Keine externen Patches, kein Docker nötig: das Image entsteht auf Sleipnir mit prepare.sh.
#
#   scripts/build-frontend-static.sh <version> <zielordner> [compose-datei vorheriges-image]
#
# Beispiel:
#   scripts/build-frontend-static.sh rc5-ux-1 ~/Downloads/Familien-App-rc5-ux-1 family.yaml localhost/family-frontend-static:rc4a-1
#
# Umgebung (optional): REV=<commit> (Standard HEAD), SOURCE_DATE_EPOCH (Standard: jetzt),
#   NACHWEIS=<ordner> (Testprotokolle/Screenshots, landen in nachweis/ vor den Prüfsummen).
set -euo pipefail
umask 022
[[ $# == 2 || $# == 4 ]] || { sed -n 2,12p "$0"; exit 2; }
version=$1; dest=$2; compose=${3:-}; previous=${4:-}
[[ $version =~ ^[a-z0-9][a-z0-9._-]{0,63}$ ]] || { echo "STOP Version $version"; exit 2; }
[[ ! -e $dest ]] || { echo "STOP $dest existiert bereits"; exit 1; }
repo=$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)
rev=$(git -C "$repo" rev-parse "${REV:-HEAD}^{commit}")
if [[ -z ${REV:-} ]] && ! git -C "$repo" diff --quiet HEAD -- frontend deploy scripts; then
  echo 'STOP uncommittete Änderungen in frontend/, deploy/ oder scripts/'; exit 1
fi
epoch=${SOURCE_DATE_EPOCH:-$(date +%s)}
created=$(date -u -d "@$epoch" +%Y-%m-%dT%H:%M:%SZ)
short=${rev:0:7}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
echo "Commit $rev, Version $version, Build $created"

git -C "$repo" archive "$rev" frontend deploy | tar -x -C "$work"
cd "$work/frontend"
rm -f public/sw.js public/workbox-*.js public/swe-worker-*.js
npm ci --ignore-scripts --no-audit --no-fund
SOURCE_DATE_EPOCH=$epoch GIT_COMMIT=$rev APP_VERSION=$version NEXT_TELEMETRY_DISABLED=1 npm run build 2>&1 | tee "$work/next-build.log"
for n in index user heating login admin; do [[ -f out/$n.html ]] || { echo "STOP out/$n.html fehlt"; exit 1; }; done
grep -rqF "$short" out/_next/static/chunks && grep -rqF "$version" out/_next/static/chunks || { echo 'STOP Commit nicht in der Versionsanzeige'; exit 1; }

tpl=$work/deploy/frontend-static
render(){ sed -e "s/@REVISION@/$rev/g; s/@SHORT@/$short/g; s/@VERSION@/$version/g; s/@CREATED@/$created/g; s/@CREATED_NOZ@/${created%Z}/g; s/@EPOCH@/$epoch/g" "$1" > "$2"; }
mkdir -p "$dest"/{context,source,nachweis/tests}
render "$tpl/Dockerfile.in" "$dest/context/Dockerfile"
render "$tpl/prepare.sh.in" "$dest/prepare.sh"
render "$tpl/kurztest.sh.in" "$dest/kurztest.sh"
render "$tpl/README.md.in" "$dest/README.md"
chmod 755 "$dest/prepare.sh" "$dest/kurztest.sh"
grep -rl '@[A-Z_]*@' "$dest" && { echo 'STOP unersetzte Platzhalter'; exit 1; }
[[ -f $tpl/releases/$version.md ]] && cp "$tpl/releases/$version.md" "$dest/RELEASE.md"
cp server.cjs "$dest/context/server.cjs"
cp -a out "$dest/context/out"
cp tests/static-smoke.cjs "$dest/smoke.cjs"
cp package.json package-lock.json "$dest/source/"
cp "$work/next-build.log" "$dest/nachweis/tests/"

git -C "$repo" ls-tree -r "$rev" frontend deploy | python3 -IB -c "import sys,json;print(json.dumps({l.split('\t')[1]:l.split()[2] for l in sys.stdin},indent=0,sort_keys=True))" > "$dest/nachweis/sources.json"
(cd "$dest/context/out" && find . -type f -print0 | sort -z | xargs -0 sha256sum) > "$dest/nachweis/out-dateien.sha256"
grep -rhoE '/api/[A-Za-z0-9_./:-]+' "$dest/context/out" | sed -E 's#[0-9a-f-]{8,}#ID#g' | sort -u > "$dest/nachweis/api-pfade.txt"
python3 -IB - "$dest/nachweis/build-info.json" <<PY
import json,sys,hashlib
lock=open('package-lock.json','rb').read()
pkgs=json.loads(lock)['packages']
json.dump({'tag':'localhost/family-frontend-static:$version','commit':'$rev','source_date_epoch':$epoch,'build_date':'$created',
 'app_version':'$version','node_build':'$(node -v)','npm':'$(npm -v)',
 'next':pkgs['node_modules/next']['version'],'react':pkgs['node_modules/react']['version'],
 'package_lock_sha256':hashlib.sha256(lock).hexdigest(),
 'command':'REV=$rev SOURCE_DATE_EPOCH=$epoch scripts/build-frontend-static.sh $version <zielordner>',
 'reproducibility':'Chunks byte-identisch bei Neubau im selben Pfad; die zufällige Next-BUILD_ID steckt in HTML/RSC und sw.js.'},
 open(sys.argv[1],'w'),indent=1,ensure_ascii=False)
PY

if [[ -n $compose ]]; then
  grep -qxF "    image: $previous" "$compose" || { echo "STOP $previous nicht in $compose"; exit 1; }
  mkdir -p "$work/cmp/a" "$work/cmp/b"
  cp "$compose" "$work/cmp/a/compose.yaml"
  sed "s#^    image: $previous\$#    image: localhost/family-frontend-static:$version#" "$compose" > "$work/cmp/b/compose.yaml"
  (cd "$work/cmp" && diff -u --label a/compose.yaml --label b/compose.yaml a/compose.yaml b/compose.yaml) > "$dest/compose.diff" || true
  [[ $(grep -c '^[-+]    image:' "$dest/compose.diff") == 2 ]] || { echo 'STOP Compose-Diff'; exit 1; }
fi

if [[ -n ${NACHWEIS:-} ]]; then cp -a "$NACHWEIS"/. "$dest/nachweis/"; fi
(cd "$dest" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS && sha256sum --quiet -c SHA256SUMS)
echo "Paket $dest"
echo "Nächster Schritt lokal: Tests (siehe docs/frontend-static-build.md), dann Paket packen."
