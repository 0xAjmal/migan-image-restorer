import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const ORT_PRECACHE_FILES = [
  "ort/ort-wasm-simd-threaded.jsep.mjs"
];

function skipDuplicateOrtWasm(): Plugin {
  return {
    name: "skip-duplicate-ort-wasm",
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (fileName.startsWith("assets/ort-wasm") && fileName.endsWith(".wasm")) {
          delete bundle[fileName];
        }
      }
    }
  };
}

function collectFilesRecursive(baseDir: string, subDir: string): string[] {
  const dir = path.join(baseDir, subDir);
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = path.posix.join(subDir.split(path.sep).join("/"), entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(baseDir, rel));
    } else if (
      entry.isFile() &&
      !entry.name.endsWith(".onnx") &&
      !entry.name.endsWith(".map") &&
      !entry.name.includes("avif_enc") &&
      !entry.name.includes("avifEncoderWorker") &&
      !entry.name.includes("libraw") &&
      !entry.name.includes("libheif") &&
      !entry.name.includes("heicDecoderWorker")
    ) {
      results.push(rel);
    }
  }
  return results.sort();
}

function injectSwPrecacheManifest(): Plugin {
  let outDir = "dist";
  let rootDir = process.cwd();

  return {
    name: "inject-sw-precache-manifest",
    apply: "build",
    configResolved(config) {
      rootDir = config.root;
      outDir = config.build.outDir;
    },
    closeBundle() {
      const distDir = path.resolve(rootDir, outDir);
      const swPath = path.join(distDir, "sw.js");
      if (!fs.existsSync(swPath)) return;

      const shellFiles = ["index.html", "manifest.webmanifest", "logo.svg"].filter((rel) =>
        fs.existsSync(path.join(distDir, rel))
      );
      const iconFiles = collectFilesRecursive(distDir, "icons");
      const ortFiles = ORT_PRECACHE_FILES.filter((rel) => fs.existsSync(path.join(distDir, rel)));
      const assetFiles = collectFilesRecursive(distDir, "assets");
      const sampleFiles = collectFilesRecursive(distDir, "samples");

      const orderedRelFiles = [...shellFiles, ...iconFiles, ...ortFiles, ...assetFiles, ...sampleFiles];
      const precacheUrls = ["./", ...orderedRelFiles.map((rel) => `./${rel}`)];

      const hasher = crypto.createHash("sha256");
      for (const rel of orderedRelFiles) {
        hasher.update(rel);
        hasher.update("\0");
        hasher.update(fs.readFileSync(path.join(distDir, rel)));
      }
      const buildHash = hasher.digest("hex").slice(0, 12);

      const originalSw = fs.readFileSync(swPath, "utf8");
      const manifestPlaceholder = '/* __PRECACHE_MANIFEST__ */ ["./", "./index.html", "./manifest.webmanifest"]';
      if (!originalSw.includes("__BUILD_HASH__") || !originalSw.includes(manifestPlaceholder)) {
        throw new Error("dist/sw.js is missing expected __BUILD_HASH__ or __PRECACHE_MANIFEST__ placeholders");
      }

      const updatedSw = originalSw
        .replace("__BUILD_HASH__", buildHash)
        .replace(manifestPlaceholder, JSON.stringify(precacheUrls, null, 2));

      fs.writeFileSync(swPath, updatedSw, "utf8");
    }
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), skipDuplicateOrtWasm(), injectSwPrecacheManifest()],
  build: {
    assetsInlineLimit: 0
  },
  worker: { format: "es" },
  optimizeDeps: {
    exclude: ["onnxruntime-web", "libraw-wasm", "@jsquash/avif", "libheif-js"]
  }
});
