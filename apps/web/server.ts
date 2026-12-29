import { defineServerEntry } from "nitro";

export default defineServerEntry({
  bun: {
    idleTimeout: 60,
  },
});
