import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { apiBasePath } from "./src/api/client.ts";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  envPrefix: ["VITE_GOOGLE_CLIENT_ID", "VITE_DASHBOARD_REFRESH_SECONDS"],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      [apiBasePath]: "http://127.0.0.1:3000",
    },
  },
});
