import { idspPlugin } from "./src/services/idsp.server";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { whoURL } from "./src/services/who";
export default defineConfig(({ mode }) => ({
  plugins: [idspPlugin(), react(), tailwind(), {
    name: "who-public-reports",
    configureServer(server) {
      server.middlewares.use("/who-reports", async (req,res) => {
        if (req.method !== "GET") { res.statusCode=405; res.end(); return; }
        res.setHeader("Content-Type","application/json");
        try {
          const upstream=await fetch(whoURL,{signal:AbortSignal.timeout(12000)});
          if (!upstream.ok) throw Error("WHO request failed");
          const body=await upstream.json();
          res.setHeader("Cache-Control","public, max-age=900");
          res.end(JSON.stringify(body));
        } catch {
          res.statusCode=502;
          res.end(JSON.stringify({error:"WHO unavailable"}));
        }
      });
    }
  }],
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
