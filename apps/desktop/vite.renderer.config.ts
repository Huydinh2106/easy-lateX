import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { sourcemap: true },
  // Resolve the editable workspace source directly, including on Windows npm junctions.
  resolve: { alias: { "@easy-latex/latex": fileURLToPath(new URL("../../packages/latex/src/index.ts", import.meta.url)) } },
  server: { host: "127.0.0.1" }
});
