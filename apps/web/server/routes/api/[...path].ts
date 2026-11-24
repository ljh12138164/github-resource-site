import { defineHandler } from "nitro";
import { app } from "../../app.ts";

// A dedicated API route preserves Hono's 404s instead of falling through to the SPA renderer.
export default defineHandler((event) => app.fetch(event.req));
