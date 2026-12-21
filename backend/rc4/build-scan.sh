#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd -P)
cd "$here"
[[ $# == 1 && ( $1 == --check || $1 == --build-scan ) ]] || exit 2
[[ $(uname -m) == x86_64 ]] || { echo 'AMD64 required'; exit 2; }
if [[ -f "$here/source.tar" ]]; then
  sha256sum --strict --quiet -c SHA256SUMS
  python3 -IB inputs.py
  rev=$(cat REVISION)
else
  rev=$(git rev-parse --verify HEAD)
  [[ -z $(git status --porcelain --untracked-files=no) ]] || exit 1
fi
[[ $rev =~ ^[0-9a-f]{40}$ ]]
if ! tests=$(python3 -IB selftest.py 2>&1); then echo "$tests"; exit 1; fi
echo 'PASS synthetic OCI and Trivy checks (no real scan)'
if [[ $1 == --check ]]; then echo 'PASS preflight only. No Docker activity.'; exit 0; fi
unset BUILDX_BUILDER BUILDX_CONFIG BUILDKIT_HOST BUILDX_BAKE_FILE
[[ -z ${DOCKER_HOST:-} && -z ${DOCKER_CONTEXT:-} && $(docker context show) == default ]] || { echo 'Local default Docker only'; exit 2; }
[[ $(docker info --format '{{.OSType}}/{{.Architecture}}') =~ ^linux/(amd64|x86_64)$ ]]
docker buildx version
trivy=docker.io/aquasec/trivy@sha256:2549d88efbca87517ad102cbd43e741624b5ecd04cb86fa17798774f5a80844c
kit=docker.io/moby/buildkit@sha256:8733a13224e377fe2559853a728b8fe73f07aa810a159bfd8120b0e83750c483
syft=docker.io/docker/buildkit-syft-scanner@sha256:42f83d12c07dd51215962750b46707d4b3af5d96d2ff608bb8566e2d5fba9b2c
out=$(mktemp -d "$HOME/rc4-result.XXXXXXXX")
echo "Ergebnisse $out"
mkdir "$out"/{context,cache}
echo "$rev" > "$out/REVISION"
if [[ -f "$here/source.tar" ]]; then
  cp source.tar "$out/source.tar"
  cp SHA256SUMS "$out/package.sha256"
else
  git -C "$here/../.." archive "$rev" backend/src backend/tsconfig.json backend/check-runtime.cjs \
    backend/Dockerfile backend/Dockerfile.dockerignore backend/package.json backend/runtime \
    backend/rc4/install.cjs backend/rc4/modules.json shared package.json package-lock.json frontend/package.json > "$out/source.tar"
  sha256sum *.py build-scan.sh > "$out/package.sha256"
fi
(cd "$out"; sha256sum source.tar > source.tar.sha256)
tar -xf "$out/source.tar" -C "$out/context" --no-same-owner
builder="heat-rc4-$(python3 -c 'import secrets;print(secrets.token_hex(6))')"
created=0
cleanup(){
 code=$?
 trap - EXIT
 if (( created )); then docker buildx rm "$builder" || { echo "Builder prüfen $builder"; code=1; }; fi
 if (( code )); then echo 'NO-GO. Check logs and summary if available.'; fi
 echo "Exit $code   $out"
 exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
scan=(docker run --rm --cap-drop=ALL --security-opt=no-new-privileges:true --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev -v "$out/cache:/cache:rw")
"${scan[@]}" "$trivy" image --cache-dir /cache --download-db-only
cp "$out/cache/db/metadata.json" "$out/trivy-db.json"
python3 -I gate.py db "$out/trivy-db.json"
"${scan[@]}" --network none "$trivy" --cache-dir /cache --version | tee "$out/trivy-version.txt"
docker buildx create --name "$builder" --driver docker-container --driver-opt "image=$kit" >"$out/builder-name.txt"
created=1
docker buildx inspect "$builder" --bootstrap >"$out/builder.txt"
common=(docker buildx build --builder "$builder" --platform linux/amd64 --progress plain --file "$out/context/backend/Dockerfile")
# Export just the patched base once for Alpine coverage. BuildKit reuses its layers.
for role in base builder backend;do
 args=(--target "$role" --provenance=false --sbom=false)
 if [[ $role == backend ]];then
   args=(--tag "localhost/family-backend-rc4:$rev" --target runner --build-arg "VCS_REF=$rev" --provenance=mode=max --attest "type=sbom,generator=$syft")
 fi
 "${common[@]}" "${args[@]}" --metadata-file "$out/$role-meta.json" \
   --output "type=oci,compression=gzip,dest=$out/$role.oci.tar" "$out/context" 2>&1 | tee "$out/$role-build.log"
 (cd "$out"; sha256sum "$role.oci.tar" >"$role.oci.tar.sha256")
 python3 -I verify.py "$out/$role.oci.tar" "$out/$role-meta.json" "$out/$role-layout" "$rev" "$role" scan-only | tee "$out/$role-identity.json"
 opts=("${scan[@]}" --network none -v "$out/$role-layout:/image:ro" "$trivy" image --cache-dir /cache --input /image --offline-scan --skip-db-update --skip-java-db-update --scanners vuln)
 "${opts[@]}" --format json --list-all-pkgs >"$out/$role.json"
done
"${scan[@]}" --network none -v "$out/backend.json:/report.json:ro" "$trivy" convert --format cyclonedx /report.json >"$out/backend.cdx.json"
python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1]));sys.exit(0 if d.get("bomFormat")=="CycloneDX" and d.get("components") else 1)' "$out/backend.cdx.json"
python3 -I gate.py db "$out/trivy-db.json"
status=0
python3 -IB gate.py "$out" 2>&1 | tee "$out/decision.txt" || status=$?
(cd "$out"; sha256sum REVISION package.sha256 *.json *.txt *.log *.tar.sha256 >report.sha256)
echo 'Keine Freigabe für Import, Deployment oder Heizungssteuerung.'
exit "$status"
