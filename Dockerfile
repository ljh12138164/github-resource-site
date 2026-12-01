# 提取官方 Bun Alpine 二进制供运行阶段使用
FROM oven/bun:1-alpine AS bun-bin

# 构建阶段：使用 Node + pnpm 严格按 Turborepo monorepo + pnpm-lock.yaml 构建 @openpick/web SSR / Vite 产物
FROM node:24-alpine AS builder
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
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
COPY ecosystem.config.cjs ./ecosystem.config.cjs
RUN pnpm --filter @openpick/web build
RUN bun build scripts/db.mjs --target=bun --outfile=/app/release/scripts/db.mjs \
    && bun build scripts/cleanup-r2-media.ts --target=bun --outfile=/app/release/scripts/cleanup-r2-media.js

# 运行阶段：保留 Node 供 PM2 守护进程驱动，实际 SSR Web 服务由 Bun 运行
FROM node:24-alpine AS runtime
WORKDIR /app

COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun
COPY --from=bun-bin /usr/local/bin/bunx /usr/local/bin/bunx

RUN apk add --no-cache vips-tools font-wqy-zenhei && vipsthumbnail --version \
    && npm install --global pm2@latest && pm2 --version && bun --version

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    PM2_HOME=/home/node/.pm2

# 仅复制前端静态资源与 Nitro SSR 服务端产物（不含 ai-worker / worker-desktop）
COPY --from=builder --chown=node:node /app/apps/web/.output/public ./.output/public
COPY --from=builder --chown=node:node /app/apps/web/.output/server ./.output/server
COPY --from=builder --chown=node:node /app/apps/web/.output/nitro.json ./.output/nitro.json
COPY --from=builder --chown=node:node /app/ecosystem.config.cjs ./ecosystem.config.cjs
COPY --from=builder --chown=node:node /app/release/scripts/ ./scripts/
COPY --from=builder --chown=node:node /app/db ./db

RUN mkdir -p /home/node/.pm2 && chown -R node:node /home/node/.pm2

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# 由 pm2-runtime 前台守护并拉起 Bun 运行时的 SSR Web 服务
CMD ["pm2-runtime", "start", "ecosystem.config.cjs"]
