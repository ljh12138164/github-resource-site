import { builtinModules } from "node:module";
import path from "node:path";
import { build as viteBuild, defineConfig, type Plugin } from "vite";
import { nitro } from "nitro/vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** 在 `vite build` 阶段同步将 `worker/index.ts` 及其 LangChain / Drizzle 依赖打包为独立可执行的 `.output/worker/index.mjs` */
function aiWorkerBuildPlugin(): Plugin {
  let built = false;
  const nodeExternals = new Set([
    ...builtinModules,
    ...builtinModules.map((m) => `node:${m}`),
    "node:sqlite",
    "bun:sqlite",
  ]);

  return {
    name: "build-ai-worker",
    apply: "build",
    async closeBundle() {
      // 仅在 client 环境收尾时触发一次，避免多环境构建重复编译或误清空 Nitro 产物
      if (this.environment?.name !== "client" || built) return;
      built = true;

      await viteBuild({
        configFile: false,
        logLevel: "info",
        publicDir: false,
        ssr: {
          // 将纯 JS 三方库一并打入产物，使 .output/worker 可脱离 node_modules 直接部署运行
          noExternal: true,
        },
        resolve: {
          conditions: ["node", "import", "module", "default"],
        },
        build: {
          outDir: path.resolve(".output/worker"),
          emptyOutDir: true,
          ssr: path.resolve("worker/index.ts"),
          target: "node24",
          minify: false,
          rollupOptions: {
            external: (id) => nodeExternals.has(id),
            output: {
              entryFileNames: "index.mjs",
              format: "es",
            },
          },
        },
      });
    },
  };
}

export default defineConfig({
  plugins: [aiWorkerBuildPlugin(), nitro(), tailwindcss(), react()],
  ssr: {
    resolve: {
      conditions: ["module-sync", "import", "node", "default"],
      externalConditions: ["module-sync", "import", "node", "default"],
    },
  },
  environments: {
    client: {
      build: {
        rollupOptions: {
          input: "./src/entry-client.tsx",
        },
      },
    },
  },
});
