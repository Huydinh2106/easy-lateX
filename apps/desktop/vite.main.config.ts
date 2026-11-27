import { defineConfig } from "vite";

export default defineConfig({
  build: {
    sourcemap: true,
    minify: false,
    lib: {
      entry: {
        main: "src/main/index.ts",
        "formula-recognition-worker": "src/main/services/formula/formulaRecognition.worker.ts"
      },
      fileName: (_format, entryName) => `${entryName}.js`,
      formats: ["cjs"]
    },
    rollupOptions: {
      external: ["electron", "onnxruntime-node", "@huggingface/tokenizers"]
    }
  }
});
