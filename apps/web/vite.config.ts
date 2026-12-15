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
        rolldownOptions: {
          input: "./src/entry-client.tsx",
          output: {
            codeSplitting: {
              groups: [
                {
                  name: "vendor-react",
                  test: /node_modules[\\/](?:react|react-dom|react-router|react-router-dom|scheduler)[\\/]/,
                  priority: 30,
                },
                {
                  name: "vendor-gsap",
                  test: /node_modules[\\/]gsap[\\/]/,
                  priority: 20,
                },
              ],
            },
          },
        },
      },
    },
  },
});
