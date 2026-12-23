# Static Next.js export served by the versioned server.cjs. Linux/amd64.
# Build context: ./frontend. No local base image, no external patch: the only
# inputs are this directory (with package-lock.json) and the pinned public Node image.
# The manifest digest, not just the tag, pins Node and the musl ABI (same as backend/Dockerfile).
FROM node:24.24.0-alpine3.25@sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70 AS base

FROM base AS build
WORKDIR /src
COPY package.json package-lock.json ./
# Exactly the lockfile, no lifecycle scripts.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
# Tracked, generated service worker files are rebuilt from next.config.mjs.
RUN rm -rf public/sw.js public/workbox-*.js public/swe-worker-*.js out .next
ARG APP_VERSION
ARG GIT_COMMIT
ARG BUILD_DATE
ARG SOURCE_DATE_EPOCH
ENV NEXT_TELEMETRY_DISABLED=1 APP_VERSION=$APP_VERSION GIT_COMMIT=$GIT_COMMIT \
    BUILD_DATE=$BUILD_DATE SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH
# Network only for next/font/google (Inter, fetched at build time and inlined into out/).
# Reproducibility risk documented in docs/ci-cd.md; remedy: next/font/local with vendored files.
RUN set -eu; \
    echo "$GIT_COMMIT" | grep -Eq '^[0-9a-f]{40}$'; \
    echo "$APP_VERSION" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'; \
    npm run build; \
    for n in index user heating login admin; do test -f out/$n.html; done; \
    test -f out/sw.js; \
    grep -rqF "$(echo "$GIT_COMMIT" | cut -c1-7)" out/_next/static/chunks; \
    grep -rqF "$APP_VERSION" out/_next/static/chunks; \
    ! grep -rlE 'BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{36}|github_pat_' out

# Only the dynamically linked Node binary and its libraries. No shell, no apk, no npm.
FROM base AS runtime
RUN --network=none set -eu; mkdir -p /runtime/lib /runtime/usr/lib /runtime/usr/local/bin /runtime/etc /runtime/tmp; \
    chmod 1777 /runtime/tmp; cp /usr/local/bin/node /runtime/usr/local/bin/; \
    cp -L /lib/ld-musl-x86_64.so.1 /lib/libc.musl-x86_64.so.1 /runtime/lib/; \
    cp -L /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/libatomic.so.1 /runtime/usr/lib/; \
    printf 'nextjs:x:1001:1001:nextjs:/tmp:/sbin/nologin\n' >/runtime/etc/passwd; \
    printf 'nodejs:x:1001:\n' >/runtime/etc/group; \
    cp /usr/local/LICENSE /runtime/usr/local/LICENSE || test ! -f /usr/local/LICENSE

FROM scratch AS runner
ARG APP_VERSION
ARG GIT_COMMIT
ARG BUILD_DATE
LABEL org.opencontainers.image.title=family-frontend \
      org.opencontainers.image.source=https://github.com/skords83/family_app \
      org.opencontainers.image.revision=$GIT_COMMIT \
      org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.created=$BUILD_DATE \
      org.opencontainers.image.base.name=docker.io/library/node:24.24.0-alpine3.25 \
      org.opencontainers.image.base.digest=sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70
COPY --from=runtime /runtime/ /
WORKDIR /app
COPY --from=build /src/server.cjs ./
COPY --from=build /src/out/ ./out/
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 PATH=/usr/local/bin HOME=/tmp
USER 1001:1001
RUN --network=none ["/usr/local/bin/node","-e","const fs=require('node:fs'),a=require('node:assert/strict');a.equal(process.getuid(),1001);a.equal(process.version,'v24.24.0');for(const n of ['index','user','heating','login','admin'])fs.accessSync('out/'+n+'.html');a.ok(!fs.existsSync('node_modules'));a.throws(()=>fs.writeFileSync('out/probe','x'));"]
EXPOSE 3000
# Identical to the production compose healthcheck.
HEALTHCHECK --interval=10s --timeout=4s --start-period=15s --retries=4 CMD ["/usr/local/bin/node","-e","require('node:http').get('http://127.0.0.1:3000/heating',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"]
CMD ["/usr/local/bin/node","server.cjs"]
