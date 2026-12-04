import { fileURLToPath, URL } from "node:url";

import vue from "@vitejs/plugin-vue";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const ports = loadEnv(mode, fileURLToPath(new URL("..", import.meta.url)), ["PORT", "SHOWCASE_UI_PORT"]);
  const api = `http://127.0.0.1:${ports["PORT"] ?? "4310"}`;
  return {
    root: fileURLToPath(new URL(".", import.meta.url)),
    plugins: [vue()],
    server: {
      host: "127.0.0.1",
      port: Number(ports["SHOWCASE_UI_PORT"] ?? "4311"),
      proxy: {
        "/health": api,
        "/sessions": api,
      },
    },
    build: {
      outDir: fileURLToPath(new URL("../dist/web", import.meta.url)),
      emptyOutDir: true,
    },
  };
});
