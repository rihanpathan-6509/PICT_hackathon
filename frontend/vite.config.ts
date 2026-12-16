import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwind()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/recharts/")) return "recharts";
          if (id.includes("node_modules/react-dom/")) return "react-runtime";
          if (id.includes("node_modules/@radix-ui/")) return "radix";
        },
      },
    },
  },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    proxy: {
      "/api": {
        target:
          loadEnv(mode, process.cwd(), "").API_ORIGIN ||
          "http://127.0.0.1:4000",
        changeOrigin: false,
      },
    },
  },
}));
