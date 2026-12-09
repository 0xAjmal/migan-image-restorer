import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

function skipDuplicateOrtWasm(): Plugin {
  return {
    name: "skip-duplicate-ort-wasm",
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (
          fileName.startsWith("assets/ort-wasm") &&
          fileName.endsWith(".wasm")
        ) {
          delete bundle[fileName];
        }
      }
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), skipDuplicateOrtWasm()],
  worker: { format: "es" },
  optimizeDeps: {
    exclude: ["onnxruntime-web"],
  },
});
