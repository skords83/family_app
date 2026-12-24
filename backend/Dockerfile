# Linux/amd64. The manifest, not just the tag, pins Node and the libc ABI.
FROM node:24.24.0-alpine3.25@sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70 AS base
# Patch the signed Alpine packages before running a shell or accessing app inputs.
ADD --checksum=sha256:c052b732278c0ddae64ae49c1e1c0c0243a2657402a3dbd2028d6e75f24b1c8b https://dl-cdn.alpinelinux.org/alpine/v3.25/main/x86_64/busybox-1.38.0-r13.apk /tmp/busybox-1.38.0-r13.apk
ADD --checksum=sha256:dff14c9e59422138bc9317b8a6eedaf23aae8ed05b82b02a7d3a1dbf12cad7a4 https://dl-cdn.alpinelinux.org/alpine/v3.25/main/x86_64/busybox-binsh-1.38.0-r13.apk /tmp/busybox-binsh-1.38.0-r13.apk
ADD --checksum=sha256:5933ae84f4ad0d1e60752ff39a8016e4a649f0e6817f3cb712f82234a7e97b0f https://dl-cdn.alpinelinux.org/alpine/v3.25/main/x86_64/ssl_client-1.38.0-r13.apk /tmp/ssl_client-1.38.0-r13.apk
RUN --network=none ["/sbin/apk", "add", "--no-network", "--no-cache", "--upgrade", "/tmp/busybox-1.38.0-r13.apk", "/tmp/busybox-binsh-1.38.0-r13.apk", "/tmp/ssl_client-1.38.0-r13.apk"]
RUN --network=none rm -f /tmp/busybox-1.38.0-r13.apk /tmp/busybox-binsh-1.38.0-r13.apk /tmp/ssl_client-1.38.0-r13.apk && apk info -v busybox busybox-binsh ssl_client
# Never execute the npm distribution from the upstream image.
RUN --network=none rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* && ! command -v npm
FROM base AS dependencies
WORKDIR /deps
COPY package-lock.json ./
COPY backend/runtime/package-lock.json ./backend/runtime/
COPY backend/rc4/install.cjs backend/rc4/modules.json ./backend/rc4/
RUN --network=none chown 1000:1000 /deps
USER 1000:1000
RUN node backend/rc4/install.cjs

FROM base AS builder
WORKDIR /repo
COPY --from=dependencies /deps/build/ ./
COPY package.json ./
COPY backend/package.json ./backend/
COPY shared/package.json ./shared/
COPY shared/tsconfig.json shared/index.ts ./shared/
COPY shared/types/ ./shared/types/
COPY shared/constants/ ./shared/constants/
COPY backend/tsconfig.json ./backend/
COPY backend/src/ ./backend/src/
RUN --network=none node node_modules/typescript/bin/tsc -p shared && node node_modules/typescript/bin/tsc -p backend

FROM base AS production
WORKDIR /app
COPY backend/runtime/package*.json ./
COPY backend/runtime/backend/package.json ./backend/
COPY backend/runtime/shared/package.json ./shared/
COPY --from=builder /repo/backend/package.json /source/backend.json
COPY --from=builder /repo/shared/package.json /source/shared.json
COPY --from=builder /repo/package.json /source/root.json
COPY package-lock.json /source/lock.json
COPY backend/check-runtime.cjs /source/check-runtime.cjs
RUN --network=none node /source/check-runtime.cjs
COPY --from=dependencies /deps/runtime/ ./
RUN --network=none rm package-lock.json
COPY --from=builder /repo/shared/dist ./shared/dist
COPY --from=builder /repo/backend/dist ./backend/dist
# Preserve the actual linked ELF files, without apk, npm, shell or BusyBox.
# Record origins separately. Do not copy the base package DB into a different filesystem.
RUN --network=none set -eu; mkdir -p /runtime/lib /runtime/usr/lib /runtime/usr/local/bin /runtime/etc/ssl/certs /runtime/tmp; \
    chmod 1777 /runtime/tmp; cp /usr/local/bin/node /runtime/usr/local/bin/; \
    cp /etc/ssl/certs/ca-certificates.crt /runtime/etc/ssl/certs/; \
    cp -L /lib/ld-musl-x86_64.so.1 /runtime/lib/; \
    cp -L /lib/libc.musl-x86_64.so.1 /runtime/lib/; \
    cp -L /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/libatomic.so.1 /runtime/usr/lib/; \
    printf 'node:x:1000:1000:node:/tmp:/sbin/nologin\n' >/runtime/etc/passwd; \
    printf 'node:x:1000:\n' >/runtime/etc/group; \
    cp /usr/local/LICENSE /runtime/usr/local/LICENSE || test ! -f /usr/local/LICENSE

FROM scratch AS runner
ARG VCS_REF
ARG APP_VERSION=unversioned
ARG BUILD_DATE=
# de.skords.family.schema must equal the family_schema version written by src/db/migration.ts
# (checked in CI). Deployments compare it with the database before switching images.
# de.skords.family.heating-contract: version of the heating release semantics
# (backend/src/lib/heatingPolicy.ts + Loki gateway contract). With an approved heating release
# deploy.sh only accepts images that declare contract 2 or later, so neither a deployment nor a
# rollback can bring back a backend that does not know the release rules.
LABEL org.opencontainers.image.title=family-backend \
      org.opencontainers.image.source=https://github.com/skords83/family_app \
      org.opencontainers.image.revision=$VCS_REF \
      org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.created=$BUILD_DATE \
      org.opencontainers.image.base.name=docker.io/library/node:24.24.0-alpine3.25 \
      org.opencontainers.image.base.digest=sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70 \
      de.skords.family.schema=3 \
      de.skords.family.heating-contract=2
COPY --from=production /runtime/ /
COPY --from=production /app /app
ENV NODE_ENV=production PORT=3001 PATH=/usr/local/bin HOME=/tmp
WORKDIR /app/backend
USER 1000:1000
RUN --network=none ["/usr/local/bin/node","-e","const a=require('node:assert/strict');a.match(process.env.VCS_REF,/^[a-f0-9]{40}$/);a.equal(process.getuid(),1000);a.equal(process.version,'v24.24.0');for(const p of ['express','node-ical','node-cron','pg','@family/shared','./dist/routes/heating','./dist/routes/heatingControl','./dist/db/schema'])require(p);a.equal(new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin'}).resolvedOptions().timeZone,'Europe/Berlin');console.log(process.versions);"]
EXPOSE 3001
HEALTHCHECK --interval=20s --timeout=5s --start-period=45s --retries=3 CMD ["/usr/local/bin/node","-e","require('node:http').get('http://127.0.0.1:3001/api/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"]
CMD ["/usr/local/bin/node","dist/index.js"]
