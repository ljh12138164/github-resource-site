# 提取官方 Bun Alpine 二进制供运行阶段使用
FROM oven/bun:1-alpine AS bun-bin

# 构建阶段：使用 Node + pnpm 严格按 Turborepo monorepo + pnpm-lock.yaml 构建 @openpick/web SSR / Vite 产物
FROM node:24-alpine AS builder
WORKDIR /app
COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun
RUN npm install --global pnpm@12.18.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY apps/web/package.json ./apps/web/package.json
COPY apps/worker-desktop/package.json ./apps/worker-desktop/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/server-core/package.json ./packages/server-core/package.json
COPY packages/worker-core/package.json ./packages/worker-core/package.json
COPY packages/typescript-config/package.json ./packages/typescript-config/package.json
RUN pnpm install --frozen-lockfile --filter @openpick/web...
COPY apps/web ./apps/web
COPY packages/shared ./packages/shared
COPY packages/server-core ./packages/server-core
COPY packages/typescript-config ./packages/typescript-config
COPY db ./db
COPY scripts/db.mjs ./scripts/db.mjs
COPY scripts/cleanup-r2-media.ts ./scripts/cleanup-r2-media.ts
COPY scripts/verify-install-channels.ts ./scripts/verify-install-channels.ts
RUN pnpm --filter @openpick/web build
RUN bun build scripts/db.mjs --target=bun --outfile=/app/release/scripts/db.mjs \
    && bun build scripts/cleanup-r2-media.ts --target=bun --outfile=/app/release/scripts/cleanup-r2-media.js \
    && bun build scripts/verify-install-channels.ts --target=bun --outfile=/app/release/scripts/verify-install-channels.mjs

# 运行阶段：直接使用精简 Bun Alpine 运行时，避免 Node + PM2 常驻层在共享低配 ECS 上额外占用内存
FROM oven/bun:1-alpine AS runtime
WORKDIR /app

RUN apk add --no-cache vips-tools font-wqy-zenhei && vipsthumbnail --version && bun --version

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

# 仅复制前端静态资源与 Nitro SSR 服务端产物（不含 ai-worker / worker-desktop）
COPY --from=builder --chown=bun:bun /app/apps/web/.output/public ./.output/public
COPY --from=builder --chown=bun:bun /app/apps/web/.output/server ./.output/server
COPY --from=builder --chown=bun:bun /app/apps/web/.output/nitro.json ./.output/nitro.json
COPY --from=builder --chown=bun:bun /app/release/scripts/ ./scripts/
COPY --from=builder --chown=bun:bun /app/db ./db

USER bun
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:3000/api/health"]

# 直接由 Docker restart: unless-stopped 守护 Bun (--smol 压低 JSC 堆扩张上限)
CMD ["bun", "--smol", ".output/server/index.mjs"]
