# Stage 1: common base with FFmpeg/FFprobe (embedded subtitle detection and extraction).
FROM node:24-alpine AS base
# Empty Alpine mount points (/media/cdrom, floppy, usb) removed so they never show up as media folders.
RUN apk add --no-cache ffmpeg tini su-exec && rm -rf /media/cdrom /media/floppy /media/usb
WORKDIR /app

# Stage 2: tests run inside the same base image. Build with: docker build --target test .
FROM base AS test
COPY package.json package-lock.json CHANGELOG.md ./
COPY src ./src
COPY test ./test
RUN npm test

# Stage 3: runtime. No npm dependencies, no build step; the code is copied read-only, owned by root.
FROM base AS runtime
ENV NODE_ENV=production DATA_DIR=/data PORT=8080 MEDIA_DEFAULT_DIR=/media
COPY --chown=root:root package.json CHANGELOG.md LICENSE ./
COPY --chown=root:root src ./src
COPY --chown=root:root docker/entrypoint.sh /usr/local/bin/subflow-entrypoint
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# Default user: node. Started as root (--user 0:0), the entrypoint fixes /data ownership for PUID:PGID and drops privileges.
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/subflow-entrypoint"]
CMD ["node", "src/server/index.mjs"]
