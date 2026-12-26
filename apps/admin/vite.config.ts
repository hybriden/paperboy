import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const API_URL = process.env.VITE_API_URL ?? "http://localhost:8091";

export default defineConfig({
  plugins: [react()],
  // Why: The polyfill is an inline script, which the admin's script-src 'self' CSP blocks.
  build: { modulePreload: { polyfill: false } },
  server: {
    port: 8090,
    host: true,
    proxy: {
      "/api": { target: API_URL, changeOrigin: true },
      "/.well-known/oauth-": { target: API_URL, changeOrigin: true },
      "/mcp": { target: process.env.VITE_MCP_URL ?? "http://localhost:8093", changeOrigin: true },
    },
  },
  preview: { port: 8090, host: true },
});
