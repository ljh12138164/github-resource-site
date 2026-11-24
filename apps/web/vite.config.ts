import { defineConfig } from "vite";
import { nitro } from "nitro/vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [nitro(), tailwindcss(), react()],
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
