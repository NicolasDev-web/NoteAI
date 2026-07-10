import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Porta fixa 1420 é a convenção do Tauri (casada com devUrl em tauri.conf.json).
const host = process.env.TAURI_DEV_HOST;

// https://vitejs.dev/config/
export default defineConfig(async () => ({
  plugins: [react()],

  // Tauri espera uma porta fixa e falha se ela não estiver disponível.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // Não observar o core Rust — o Tauri cuida disso.
      ignored: ["**/src-tauri/**"],
    },
  },

  // Produz saída em ../dist relativa? Não — mantém em ./dist (frontendDist aponta para ../dist a partir de src-tauri).
  build: {
    // Alvos compatíveis com o WebView2 (Windows) e WebKit (macOS/Linux).
    target: "es2021",
    minify: !process.env.TAURI_DEBUG ? "esbuild" : false,
    sourcemap: !!process.env.TAURI_DEBUG,
  },
}));
