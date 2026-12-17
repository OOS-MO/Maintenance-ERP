import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Dev server: 0.0.0.0:3000 (single origin for the sandbox gateway).
// The Fastify backend runs internally on 127.0.0.1:4000 and is proxied
// under /api and /uploads. In production the backend serves the built
// SPA from the same port - no proxy needed.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "0.0.0.0",
    port: 3000,
    allowedHosts: true,
    proxy: {
      "/api": "http://127.0.0.1:4000",
      "/uploads": "http://127.0.0.1:4000",
    },
  },
  build: {
    outDir: "dist",
  },
});
